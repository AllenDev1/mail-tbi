// Package stalwart talks to the Stalwart mail server (v1.x):
//   - end-user credential checks and impersonation over standard JMAP;
//   - administration (domains, accounts, group addresses, settings) over
//     Stalwart's management JMAP objects (capability urn:stalwart:jmap,
//     methods "x:<Object>/get|set|query").
//
// Object and property names were verified against Stalwart 1.2.4 and its
// published schema (GET /api/schema). Everything Stalwart-specific is kept
// in this package so an upgrade touches one place.
package stalwart

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"
)

var (
	ErrBadCredentials = errors.New("invalid credentials")
	ErrNotFound       = errors.New("not found")
)

type Client struct {
	base    string
	user    string // service account: an Admin-role account, also used for impersonation
	pass    string
	http    *http.Client
	adminHd string
}

// New returns a client acting as the given administrator account.
func New(base, user, pass string) *Client {
	return &Client{
		base: base, user: user, pass: pass,
		http:    &http.Client{Timeout: 20 * time.Second},
		adminHd: basic(user, pass),
	}
}

func basic(user, pass string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass))
}

func (c *Client) Base() string { return c.base }

// ImpersonationAuth is the Authorization header that opens a JMAP session as
// login, using Stalwart's "<target>%<impersonator>" sign-in with the service
// account's own password. Use it only after the user proved their password.
func (c *Client) ImpersonationAuth(login string) string {
	return basic(login+"%"+c.user, c.pass)
}

// JMAPSession is the subset of the JMAP session object the API needs.
type JMAPSession struct {
	Username        string            `json:"username"`
	PrimaryAccounts map[string]string `json:"primaryAccounts"`
}

// VerifyCredentials checks a user's own password by opening a JMAP session with it.
// Username in the result is the account's primary address, even when an alias was used.
func (c *Client) VerifyCredentials(ctx context.Context, login, password string) (*JMAPSession, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/jmap/session", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", basic(login, password))
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return nil, ErrBadCredentials
	case resp.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("stalwart session: HTTP %d", resp.StatusCode)
	}
	var s JMAPSession
	if err := json.NewDecoder(resp.Body).Decode(&s); err != nil {
		return nil, err
	}
	// An app password opens a session too. It lacks the permission to read the
	// account's password settings (AppPasswordDisabled), so this call tells
	// the real password apart: an app password must not sign in to the web or
	// mobile app, nor confirm a password change or a two-step setting.
	err = c.callAs(ctx, basic(login, password), "x:AccountPassword/get", map[string]any{"ids": nil}, nil)
	var se SetError
	switch {
	case errors.As(err, &se) && se.Type == "forbidden", errors.Is(err, ErrBadCredentials):
		return nil, ErrBadCredentials
	case err != nil:
		return nil, err
	}
	return &s, nil
}

// ------------------------------------------------------------ JMAP plumbing

type invocation [3]json.RawMessage

// SetError is one entry of notCreated / notUpdated / notDestroyed.
type SetError struct {
	Type        string   `json:"type"`
	Description string   `json:"description"`
	Properties  []string `json:"properties"`
}

func (e SetError) Error() string {
	msg := e.Type
	if e.Description != "" {
		msg += ": " + e.Description
	}
	if len(e.Properties) > 0 {
		msg += fmt.Sprintf(" %v", e.Properties)
	}
	return msg
}

type setResponse struct {
	Created      map[string]struct{ ID string } `json:"created"`
	NotCreated   map[string]SetError            `json:"notCreated"`
	NotUpdated   map[string]SetError            `json:"notUpdated"`
	NotDestroyed map[string]SetError            `json:"notDestroyed"`
}

// call sends one management method call as the service account and decodes
// its arguments into out.
func (c *Client) call(ctx context.Context, method string, args any, out any) error {
	err := c.callAs(ctx, c.adminHd, method, args, out)
	if errors.Is(err, ErrBadCredentials) {
		return errors.New("stalwart rejected the service account credentials (HTTP 401)")
	}
	return err
}

// callAs sends one method call with the given Authorization header.
func (c *Client) callAs(ctx context.Context, auth, method string, args any, out any) error {
	argBytes, err := json.Marshal(args)
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]any{
		"using":       []string{"urn:ietf:params:jmap:core", "urn:stalwart:jmap"},
		"methodCalls": []any{[]any{method, json.RawMessage(argBytes), "0"}},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/jmap/", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return ErrBadCredentials
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("stalwart %s: HTTP %d: %.300s", method, resp.StatusCode, raw)
	}
	var r struct {
		MethodResponses []invocation `json:"methodResponses"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return err
	}
	if len(r.MethodResponses) == 0 {
		return fmt.Errorf("stalwart %s: empty response", method)
	}
	var name string
	_ = json.Unmarshal(r.MethodResponses[0][0], &name)
	if name == "error" {
		var e SetError
		_ = json.Unmarshal(r.MethodResponses[0][1], &e)
		return fmt.Errorf("stalwart %s: %w", method, e)
	}
	if out != nil {
		return json.Unmarshal(r.MethodResponses[0][1], out)
	}
	return nil
}

// Get fetches objects ("x:Domain", ...) by id; ids == nil means all.
func (c *Client) Get(ctx context.Context, object string, ids []string, properties []string, list any) error {
	args := map[string]any{"ids": ids}
	if properties != nil {
		args["properties"] = properties
	}
	var r struct {
		List json.RawMessage `json:"list"`
	}
	if err := c.call(ctx, object+"/get", args, &r); err != nil {
		return err
	}
	return json.Unmarshal(r.List, list)
}

func (c *Client) Create(ctx context.Context, object string, value any) (string, error) {
	var r setResponse
	if err := c.call(ctx, object+"/set", map[string]any{"create": map[string]any{"n": value}}, &r); err != nil {
		return "", err
	}
	if e, ok := r.NotCreated["n"]; ok {
		return "", e
	}
	return r.Created["n"].ID, nil
}

// Update applies a JMAP patch (property paths such as "credentials/0/secret").
func (c *Client) Update(ctx context.Context, object, id string, patch map[string]any) error {
	var r setResponse
	if err := c.call(ctx, object+"/set", map[string]any{"update": map[string]any{id: patch}}, &r); err != nil {
		return err
	}
	if e, ok := r.NotUpdated[id]; ok {
		if e.Type == "notFound" {
			return ErrNotFound
		}
		return e
	}
	return nil
}

func (c *Client) Destroy(ctx context.Context, object, id string) error {
	var r setResponse
	if err := c.call(ctx, object+"/set", map[string]any{"destroy": []string{id}}, &r); err != nil {
		return err
	}
	if e, ok := r.NotDestroyed[id]; ok {
		if e.Type == "notFound" {
			return ErrNotFound
		}
		return e
	}
	return nil
}

// ------------------------------------------------------------------ objects

// Variant is a tagged union value such as {"@type": "Admin"}.
type Variant struct {
	Type string `json:"@type"`
}

type Domain struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Enable      bool   `json:"enable"`
	DNSZoneFile string `json:"dnsZoneFile,omitempty"`
}

type Alias struct {
	Name     string `json:"name"`
	DomainID string `json:"domainId"`
	Enable   bool   `json:"enable"`
}

type Credential struct {
	Type string `json:"@type"`
}

type Account struct {
	ID            string                `json:"id"`
	Type          string                `json:"@type"` // User | Group | Resource
	Name          string                `json:"name"`  // local part
	DomainID      string                `json:"domainId"`
	EmailAddress  string                `json:"emailAddress"`
	Description   *string               `json:"description"`
	Aliases       map[string]Alias      `json:"aliases"`
	Roles         Variant               `json:"roles"`
	Quotas        map[string]int64      `json:"quotas"`
	UsedDiskQuota int64                 `json:"usedDiskQuota"`
	Credentials   map[string]Credential `json:"credentials"`
}

func (a *Account) IsAdmin() bool { return a.Roles.Type == "Admin" }

func (a *Account) DisplayName() string {
	if a.Description != nil {
		return *a.Description
	}
	return ""
}

type MailingList struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	DomainID     string          `json:"domainId"`
	EmailAddress string          `json:"emailAddress"`
	Description  *string         `json:"description"`
	Recipients   map[string]bool `json:"recipients"`
}

func (c *Client) Domains(ctx context.Context) ([]Domain, error) {
	var out []Domain
	err := c.Get(ctx, "x:Domain", nil, []string{"id", "name", "enable"}, &out)
	return out, err
}

// CreateDomain adds a hosted domain with server-managed DKIM keys and manual
// DNS (records are published by the admin; nothing changes for the domain
// until its MX points here).
// CreateDomain adds a hosted domain. relay=true is for a domain whose mail is
// still received elsewhere (e.g. Zoho): mail from our users to addresses that
// do not exist here is then passed on to the domain's current MX instead of
// being rejected as "mailbox does not exist".
func (c *Client) CreateDomain(ctx context.Context, name string, relay bool) (string, error) {
	return c.Create(ctx, "x:Domain", map[string]any{
		"name":                  name,
		"certificateManagement": Variant{"Manual"},
		"dnsManagement":         Variant{"Manual"},
		"dkimManagement":        Variant{"Automatic"},
		"allowRelaying":         relay,
	})
}

// SetDomainRelaying switches split delivery on (mail still received elsewhere)
// or off (this server is the domain's MX).
func (c *Client) SetDomainRelaying(ctx context.Context, id string, relay bool) error {
	return c.Update(ctx, "x:Domain", id, map[string]any{"allowRelaying": relay})
}

// DomainZone returns the BIND-style zone text Stalwart generates for the domain.
func (c *Client) DomainZone(ctx context.Context, id string) (string, error) {
	var out []Domain
	if err := c.Get(ctx, "x:Domain", []string{id}, []string{"name", "dnsZoneFile"}, &out); err != nil {
		return "", err
	}
	if len(out) == 0 {
		return "", ErrNotFound
	}
	return out[0].DNSZoneFile, nil
}

// Accounts returns every user account.
func (c *Client) Accounts(ctx context.Context) ([]Account, error) {
	var q struct {
		IDs []string `json:"ids"`
	}
	if err := c.call(ctx, "x:Account/query", map[string]any{"filter": map[string]any{}}, &q); err != nil {
		return nil, err
	}
	if len(q.IDs) == 0 {
		return nil, nil
	}
	var all []Account
	for start := 0; start < len(q.IDs); start += 400 {
		end := min(start+400, len(q.IDs))
		var page []Account
		if err := c.Get(ctx, "x:Account", q.IDs[start:end], nil, &page); err != nil {
			return nil, err
		}
		all = append(all, page...)
	}
	users := all[:0]
	for _, a := range all {
		if a.Type == "" || a.Type == "User" {
			users = append(users, a)
		}
	}
	return users, nil
}

func (c *Client) MailingLists(ctx context.Context) ([]MailingList, error) {
	var out []MailingList
	err := c.Get(ctx, "x:MailingList", nil, nil, &out)
	return out, err
}

// ---------------------------------------------------------------- directory

// Directory is a point-in-time view of domains and accounts with address lookups.
type Directory struct {
	Domains    []Domain
	Accounts   []Account
	domainName map[string]string // id -> name
	domainID   map[string]string // name -> id
}

func (c *Client) Directory(ctx context.Context) (*Directory, error) {
	ds, err := c.Domains(ctx)
	if err != nil {
		return nil, err
	}
	as, err := c.Accounts(ctx)
	if err != nil {
		return nil, err
	}
	return NewDirectory(ds, as), nil
}

func NewDirectory(ds []Domain, as []Account) *Directory {
	d := &Directory{Domains: ds, Accounts: as, domainName: map[string]string{}, domainID: map[string]string{}}
	for _, x := range ds {
		d.domainName[x.ID] = x.Name
		d.domainID[x.Name] = x.ID
	}
	return d
}

func (d *Directory) DomainName(id string) string { return d.domainName[id] }
func (d *Directory) DomainID(name string) string { return d.domainID[name] }

// Addresses lists the account's primary address followed by its enabled aliases.
func (d *Directory) Addresses(a *Account) []string {
	out := []string{a.EmailAddress}
	keys := make([]string, 0, len(a.Aliases))
	for k := range a.Aliases {
		keys = append(keys, k)
	}
	// Keys are "0", "1", ... : order numerically.
	slices.SortFunc(keys, func(x, y string) int { return cmp.Or(cmp.Compare(len(x), len(y)), strings.Compare(x, y)) })
	for _, k := range keys {
		al := a.Aliases[k]
		if !al.Enable {
			continue
		}
		if dn := d.domainName[al.DomainID]; dn != "" {
			out = append(out, al.Name+"@"+dn)
		}
	}
	return out
}

// FindByAddress resolves an address (primary or alias, case-insensitive) to its account.
func (d *Directory) FindByAddress(addr string) *Account {
	for i := range d.Accounts {
		for _, e := range d.Addresses(&d.Accounts[i]) {
			if strings.EqualFold(e, addr) {
				return &d.Accounts[i]
			}
		}
	}
	return nil
}

func (d *Directory) FindByID(id string) *Account {
	for i := range d.Accounts {
		if d.Accounts[i].ID == id {
			return &d.Accounts[i]
		}
	}
	return nil
}

// PrivateNetworks are the private source ranges, the fallback when the API's
// own address is not configured.
var PrivateNetworks = map[string]bool{"10.0.0.0/8": true, "172.16.0.0/12": true, "192.168.0.0/16": true, "127.0.0.0/8": true}

// TrustedSources returns the networks a restricted password is accepted from:
// the API's fixed address when known, else every private range. The narrow
// form matters: Docker's userland proxy can make internet clients appear to
// come from the bridge gateway, which is inside the private ranges.
func TrustedSources(apiIP string) map[string]bool {
	ip := net.ParseIP(apiIP)
	if ip == nil {
		return PrivateNetworks
	}
	if ip.To4() != nil {
		return map[string]bool{ip.String() + "/32": true}
	}
	return map[string]bool{ip.String() + "/128": true}
}

// passwordKeys returns the keys of the account's password credentials.
func passwordKeys(a *Account) []string {
	var keys []string
	for k, c := range a.Credentials {
		if c.Type == "Password" {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	return keys
}

// PasswordPatch returns the patch that sets an account's password, keeping
// the credential's other settings (such as allowedIps).
func PasswordPatch(a *Account, password string) map[string]any {
	if keys := passwordKeys(a); len(keys) > 0 {
		return map[string]any{"credentials/" + keys[0] + "/secret": password}
	}
	return map[string]any{"credentials/" + fmt.Sprint(len(a.Credentials)+100): map[string]any{"@type": "Password", "secret": password}}
}

// PasswordChangePatch sets a new password and removes every app password, so
// a mail app set up by someone who knew the old password stops working too.
// Build it from a fresh Account (see Client.Account).
func PasswordChangePatch(a *Account, password string) map[string]any {
	patch := PasswordPatch(a, password)
	maps.Copy(patch, RemoveAppPasswordsPatch(a))
	return patch
}

// SetPassword changes an account's password and removes its app passwords.
func (c *Client) SetPassword(ctx context.Context, id, password string) error {
	a, err := c.Account(ctx, id)
	if err != nil {
		return err
	}
	return c.Update(ctx, "x:Account", a.ID, PasswordChangePatch(a, password))
}

// RestrictPassword limits where the account's password is accepted. Given the
// API's address (TrustedSources), the password alone is useless for IMAP/SMTP
// from the internet: used for accounts protected by two-step sign-in in the
// API. An empty set lifts the restriction.
func (c *Client) RestrictPassword(ctx context.Context, a *Account, sources map[string]bool) error {
	if sources == nil {
		sources = map[string]bool{}
	}
	patch := map[string]any{}
	for _, k := range passwordKeys(a) {
		patch["credentials/"+k+"/allowedIps"] = sources
	}
	if len(patch) == 0 {
		return nil
	}
	return c.Update(ctx, "x:Account", a.ID, patch)
}
