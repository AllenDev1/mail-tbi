package stalwart

import (
	"context"
	"errors"
	"time"
)

// App passwords let mail apps (Outlook, Apple Mail, Thunderbird, phone mail
// apps) sign in over IMAP, SMTP, POP3, ManageSieve, CalDAV and CardDAV
// without the account's own password, which two-step sign-in limits to the
// API. Stalwart generates each secret and returns it only when it is created.
// They are managed as the user (impersonation), so Stalwart applies its own
// per-account limit.

// ErrAppPasswordLimit means the account already has as many app passwords as
// Stalwart allows (5 by default).
var ErrAppPasswordLimit = errors.New("app password limit reached")

// AppPasswordDisabled are the permissions an app password does not get. Mail
// apps never need them. Without them an app password cannot change the
// password, manage app passwords, API keys or OAuth, and cannot pass for the
// real password: VerifyCredentials asks for x:AccountPassword, which needs
// sysAccountPasswordGet.
var AppPasswordDisabled = []string{
	"sysAccountPasswordGet", "sysAccountPasswordUpdate",
	"sysAppPasswordGet", "sysAppPasswordCreate", "sysAppPasswordUpdate", "sysAppPasswordDestroy", "sysAppPasswordQuery",
	"sysApiKeyGet", "sysApiKeyCreate", "sysApiKeyUpdate", "sysApiKeyDestroy", "sysApiKeyQuery",
	"sysOAuthClientGet", "sysOAuthClientCreate", "sysOAuthClientUpdate", "sysOAuthClientDestroy", "sysOAuthClientQuery",
	"sysOAuthGrantGet", "sysOAuthGrantDestroy", "sysOAuthGrantQuery",
}

type AppPassword struct {
	ID          string    `json:"id"`
	Description string    `json:"description"`
	CreatedAt   time.Time `json:"createdAt"`
}

// AppPasswords lists the account's app passwords (never their secrets).
func (c *Client) AppPasswords(ctx context.Context, login string) ([]AppPassword, error) {
	var r struct {
		List []AppPassword `json:"list"`
	}
	err := c.callAs(ctx, c.ImpersonationAuth(login), "x:AppPassword/get",
		map[string]any{"ids": nil, "properties": []string{"id", "description", "createdAt"}}, &r)
	return r.List, err
}

// CreateAppPassword adds an app password for mail apps and returns it with its
// secret, which Stalwart shows only this once.
func (c *Client) CreateAppPassword(ctx context.Context, login, description string) (*AppPassword, string, error) {
	disabled := make(map[string]bool, len(AppPasswordDisabled))
	for _, p := range AppPasswordDisabled {
		disabled[p] = true
	}
	var r struct {
		Created    map[string]struct{ ID, Secret string } `json:"created"`
		NotCreated map[string]SetError                    `json:"notCreated"`
	}
	err := c.callAs(ctx, c.ImpersonationAuth(login), "x:AppPassword/set", map[string]any{"create": map[string]any{"n": map[string]any{
		"description": description,
		"permissions": map[string]any{"@type": "Disable", "permissions": disabled},
	}}}, &r)
	if err != nil {
		return nil, "", err
	}
	if e, ok := r.NotCreated["n"]; ok {
		if e.Type == "overQuota" {
			return nil, "", ErrAppPasswordLimit
		}
		return nil, "", e
	}
	n := r.Created["n"]
	if n.ID == "" || n.Secret == "" {
		return nil, "", errors.New("stalwart created the app password without returning it")
	}
	return &AppPassword{ID: n.ID, Description: description, CreatedAt: time.Now().UTC()}, n.Secret, nil
}

// DeleteAppPassword removes one of the account's app passwords.
func (c *Client) DeleteAppPassword(ctx context.Context, login, id string) error {
	var r setResponse
	err := c.callAs(ctx, c.ImpersonationAuth(login), "x:AppPassword/set", map[string]any{"destroy": []string{id}}, &r)
	if err != nil {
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

// Account fetches one account directly, bypassing any cached directory: its
// credentials are then current.
func (c *Client) Account(ctx context.Context, id string) (*Account, error) {
	var out []Account
	if err := c.Get(ctx, "x:Account", []string{id}, nil, &out); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, ErrNotFound
	}
	return &out[0], nil
}

// RemoveAppPasswordsPatch returns the patch that deletes every app password of
// the account (when its password changes). Build it from a fresh Account:
// Stalwart renumbers the credentials after a removal.
func RemoveAppPasswordsPatch(a *Account) map[string]any {
	patch := map[string]any{}
	for k, c := range a.Credentials {
		if c.Type == "AppPassword" {
			patch["credentials/"+k] = nil
		}
	}
	return patch
}
