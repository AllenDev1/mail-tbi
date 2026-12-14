// Package admin is the company's central console: accounts, group addresses,
// hosted domains and their DNS health, background jobs and the audit trail.
// Every route requires an administrator session.
package admin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/AllenDev1/mail-tbi/backend/internal/auth"
	"github.com/AllenDev1/mail-tbi/backend/internal/cloudflare"
	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/queue"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

type Service struct {
	db          *pgxpool.Pool
	st          *stalwart.Client
	auth        *auth.Service
	q           *queue.Queue
	mailHost    string
	serviceUser string
	cf          *cloudflare.Client // nil when CLOUDFLARE_API_TOKEN is not set
}

func New(db *pgxpool.Pool, st *stalwart.Client, a *auth.Service, q *queue.Queue, mailHost, serviceUser string) *Service {
	return &Service{db: db, st: st, auth: a, q: q, mailHost: mailHost, serviceUser: strings.ToLower(serviceUser)}
}

func (s *Service) Routes(mux *http.ServeMux) {
	h := func(pattern string, fn http.HandlerFunc) { mux.Handle(pattern, s.auth.RequireAdmin(fn)) }
	h("GET /api/admin/users", s.listUsers)
	h("POST /api/admin/users", s.createUser)
	h("PATCH /api/admin/users/{id}", s.updateUser)
	h("DELETE /api/admin/users/{id}", s.deleteUser)
	h("DELETE /api/admin/users/{id}/2fa", s.resetTwoFactor)
	h("GET /api/admin/groups", s.listGroups)
	h("POST /api/admin/groups", s.createGroup)
	h("PATCH /api/admin/groups/{id}", s.updateGroup)
	h("DELETE /api/admin/groups/{id}", s.deleteGroup)
	h("GET /api/admin/domains", s.listDomains)
	h("POST /api/admin/domains", s.createDomain)
	h("GET /api/admin/domains/{name}/dns", s.domainDNS)
	h("GET /api/admin/cloudflare", s.cloudflareZones)
	h("POST /api/admin/domains/{name}/setup", s.setupDomain)
	h("GET /api/admin/domains/{name}/mx", s.mxPreview)
	h("POST /api/admin/domains/{name}/mx", s.mxSwitch)
	h("DELETE /api/admin/domains/{name}/mx", s.mxUndo)
	h("GET /api/admin/system", s.system)
	h("GET /api/admin/audit", s.auditLog)
}

// RegisterJobs wires the background jobs this package owns.
func (s *Service) RegisterJobs(q *queue.Queue) {
	q.Handle("dns.check", func(ctx context.Context, _ json.RawMessage) error { return s.checkAllDomains(ctx) })
}

var (
	emailRe  = regexp.MustCompile(`^[a-z0-9._+\-]{1,64}@[a-z0-9.\-]{1,253}\.[a-z]{2,}$`)
	domainRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9\-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$`)
)

// storeError answers a change the mail server would not make. Its raw error names internal
// objects, properties and URLs, so that goes to the log; the administrator gets words to act on.
// what is the attempted change ("create the account"); conflict says what a duplicate means here.
func storeError(w http.ResponseWriter, r *http.Request, what, conflict string, err error) {
	slog.Warn("mail server refused a change", "method", r.Method, "path", r.URL.Path, "what", what, "err", err)
	var se stalwart.SetError
	switch {
	case errors.Is(err, stalwart.ErrNotFound):
		httpx.Error(w, http.StatusNotFound, "could not "+what+": it no longer exists; reload the page")
	case errors.As(err, &se) && isDuplicate(se):
		httpx.Error(w, http.StatusConflict, "could not "+what+": "+conflict)
	case errors.As(err, &se):
		httpx.Error(w, http.StatusBadRequest, "could not "+what+": the mail server refused it; check the details and try again")
	default:
		httpx.Error(w, http.StatusBadGateway, "could not "+what+": the mail server did not answer; try again in a moment")
	}
}

// isDuplicate tells whether the mail server refused because the name or address is taken.
func isDuplicate(e stalwart.SetError) bool {
	if e.Type == "alreadyExists" || e.Type == "primaryKeyViolation" {
		return true
	}
	d := strings.ToLower(e.Description)
	return strings.Contains(d, "already exists") || strings.Contains(d, "already in use")
}

func (s *Service) audit(r *http.Request, action, target string, detail any) {
	b, _ := json.Marshal(detail)
	actor := auth.FromContext(r.Context()).Login
	_, _ = s.db.Exec(r.Context(), `INSERT INTO audit_log(actor, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5)`,
		actor, action, target, b, httpx.ClientIP(r))
}

func (s *Service) directory(w http.ResponseWriter, r *http.Request) *stalwart.Directory {
	d, err := s.auth.Directory(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return nil
	}
	return d
}

// address is one parsed, validated address on a hosted domain.
type address struct{ local, domainID, full string }

// parseAddresses lower-cases and checks that every address is on a hosted domain.
func parseAddresses(d *stalwart.Directory, addrs []string) ([]address, error) {
	var out []address
	seen := map[string]bool{}
	for _, a := range addrs {
		a = strings.ToLower(strings.TrimSpace(a))
		if a == "" || seen[a] {
			continue
		}
		if !emailRe.MatchString(a) {
			return nil, fmt.Errorf("%q is not a valid address", a)
		}
		at := strings.LastIndex(a, "@")
		id := d.DomainID(a[at+1:])
		if id == "" {
			return nil, fmt.Errorf("%q is not on a domain hosted here; add the domain first", a)
		}
		seen[a] = true
		out = append(out, address{local: a[:at], domainID: id, full: a})
	}
	return out, nil
}

func aliasMap(addrs []address) map[string]any {
	m := map[string]any{}
	for i, a := range addrs {
		m[strconv.Itoa(i)] = map[string]any{"name": a.local, "domainId": a.domainID, "enable": true}
	}
	return m
}

func (s *Service) done(r *http.Request) { s.auth.InvalidateDirectory() }

// --------------------------------------------------------------------- users

type userView struct {
	ID          string   `json:"id"`
	Email       string   `json:"email"`
	DisplayName string   `json:"displayName"`
	Emails      []string `json:"emails"`
	QuotaMB     int64    `json:"quotaMB"`
	UsedMB      int64    `json:"usedMB"`
	IsAdmin     bool     `json:"isAdmin"`
	TwoFactor   bool     `json:"twoFactor"`
}

func (s *Service) listUsers(w http.ResponseWriter, r *http.Request) {
	d := s.directory(w, r)
	if d == nil {
		return
	}
	mfa, err := s.auth.TwoFactorLogins(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := []userView{}
	for i := range d.Accounts {
		a := &d.Accounts[i]
		if strings.EqualFold(a.EmailAddress, s.serviceUser) {
			continue // the API's own service account is not a person
		}
		out = append(out, userView{
			ID: a.ID, Email: a.EmailAddress, DisplayName: a.DisplayName(), Emails: d.Addresses(a),
			QuotaMB: a.Quotas["maxDiskQuota"] >> 20, UsedMB: a.UsedDiskQuota >> 20, IsAdmin: a.IsAdmin(),
			TwoFactor: mfa[strings.ToLower(a.EmailAddress)],
		})
	}
	slices.SortFunc(out, func(a, b userView) int { return strings.Compare(a.Email, b.Email) })
	httpx.JSON(w, http.StatusOK, out)
}

type userInput struct {
	DisplayName *string  `json:"displayName"`
	Email       string   `json:"email"`   // primary address; also the sign-in name
	Aliases     []string `json:"aliases"` // extra addresses, on any hosted domain
	Password    *string  `json:"password"`
	QuotaMB     *int64   `json:"quotaMB"`
	IsAdmin     *bool    `json:"isAdmin"`
}

func checkPassword(p string) error { return auth.CheckPassword(p) }

func role(isAdmin bool) stalwart.Variant {
	if isAdmin {
		return stalwart.Variant{Type: "Admin"}
	}
	return stalwart.Variant{Type: "User"}
}

func (s *Service) createUser(w http.ResponseWriter, r *http.Request) {
	var in userInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	d := s.directory(w, r)
	if d == nil {
		return
	}
	addrs, err := parseAddresses(d, append([]string{in.Email}, in.Aliases...))
	if err != nil || len(addrs) == 0 {
		httpx.Error(w, http.StatusBadRequest, errString(err, "a primary address is required"))
		return
	}
	for _, a := range addrs {
		if d.FindByAddress(a.full) != nil {
			httpx.Error(w, http.StatusConflict, a.full+" is already in use")
			return
		}
	}
	if in.Password == nil {
		httpx.Error(w, http.StatusBadRequest, "an initial password is required")
		return
	}
	if err := checkPassword(*in.Password); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	acct := map[string]any{
		"@type":       "User",
		"name":        addrs[0].local,
		"domainId":    addrs[0].domainID,
		"credentials": map[string]any{"0": map[string]any{"@type": "Password", "secret": *in.Password}},
		"roles":       role(in.IsAdmin != nil && *in.IsAdmin),
		"aliases":     aliasMap(addrs[1:]),
	}
	if in.DisplayName != nil {
		acct["description"] = strings.TrimSpace(*in.DisplayName)
	}
	if in.QuotaMB != nil && *in.QuotaMB > 0 {
		acct["quotas"] = map[string]any{"maxDiskQuota": *in.QuotaMB << 20}
	}
	id, err := s.st.Create(r.Context(), "x:Account", acct)
	if err != nil {
		storeError(w, r, "create the account", "that address is already in use", err)
		return
	}
	s.done(r)
	s.audit(r, "user.create", addrs[0].full, map[string]any{"id": id, "aliases": len(addrs) - 1, "admin": in.IsAdmin != nil && *in.IsAdmin})
	httpx.JSON(w, http.StatusCreated, map[string]string{"id": id})
}

// target loads the account an admin is about to change, refusing the service account.
func (s *Service) target(w http.ResponseWriter, r *http.Request) (*stalwart.Directory, *stalwart.Account) {
	d := s.directory(w, r)
	if d == nil {
		return nil, nil
	}
	a := d.FindByID(r.PathValue("id"))
	if a == nil {
		httpx.Error(w, http.StatusNotFound, "no such account")
		return nil, nil
	}
	if strings.EqualFold(a.EmailAddress, s.serviceUser) {
		httpx.Error(w, http.StatusForbidden, "the API service account is managed by `api provision`")
		return nil, nil
	}
	return d, a
}

func (s *Service) updateUser(w http.ResponseWriter, r *http.Request) {
	var in userInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	d, a := s.target(w, r)
	if a == nil {
		return
	}
	self := strings.EqualFold(a.EmailAddress, auth.FromContext(r.Context()).Login)
	patch := map[string]any{}
	detail := map[string]any{}
	revoke := false
	if in.DisplayName != nil {
		patch["description"] = strings.TrimSpace(*in.DisplayName)
		detail["displayName"] = *in.DisplayName
	}
	if in.Aliases != nil {
		addrs, err := parseAddresses(d, in.Aliases)
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		for _, x := range addrs {
			if owner := d.FindByAddress(x.full); owner != nil && owner.ID != a.ID {
				httpx.Error(w, http.StatusConflict, x.full+" belongs to "+owner.EmailAddress)
				return
			}
		}
		addrs = slices.DeleteFunc(addrs, func(x address) bool { return strings.EqualFold(x.full, a.EmailAddress) })
		patch["aliases"] = aliasMap(addrs)
		detail["aliases"] = len(addrs)
	}
	if in.Password != nil {
		if err := checkPassword(*in.Password); err != nil {
			httpx.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		// Fresh credentials: the directory may be a minute old, and app
		// passwords created since then must go too.
		fresh, err := s.st.Account(r.Context(), a.ID)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		maps.Copy(patch, stalwart.PasswordChangePatch(fresh, *in.Password))
		detail["password"] = "reset"
		revoke = true
	}
	if in.QuotaMB != nil {
		if *in.QuotaMB > 0 {
			patch["quotas/maxDiskQuota"] = *in.QuotaMB << 20
		} else {
			patch["quotas/maxDiskQuota"] = nil
		}
		detail["quotaMB"] = *in.QuotaMB
	}
	if in.IsAdmin != nil {
		if self && !*in.IsAdmin {
			httpx.Error(w, http.StatusBadRequest, "you cannot remove your own admin role")
			return
		}
		patch["roles"] = role(*in.IsAdmin)
		detail["admin"] = *in.IsAdmin
		revoke = true // sessions carry the old role until re-issued
	}
	if len(patch) == 0 {
		httpx.Error(w, http.StatusBadRequest, "nothing to change")
		return
	}
	if err := s.st.Update(r.Context(), "x:Account", a.ID, patch); err != nil {
		storeError(w, r, "update the account", "that address is already in use", err)
		return
	}
	s.done(r)
	if revoke && self {
		_ = s.auth.RevokeOthers(r) // keep the admin's own session
	} else if revoke {
		_ = s.auth.RevokeAll(r.Context(), a.EmailAddress)
	}
	s.audit(r, "user.update", a.EmailAddress, detail)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) deleteUser(w http.ResponseWriter, r *http.Request) {
	_, a := s.target(w, r)
	if a == nil {
		return
	}
	if strings.EqualFold(a.EmailAddress, auth.FromContext(r.Context()).Login) {
		httpx.Error(w, http.StatusBadRequest, "you cannot delete your own account")
		return
	}
	if err := s.st.Destroy(r.Context(), "x:Account", a.ID); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.done(r)
	_ = s.auth.RevokeAll(r.Context(), a.EmailAddress)
	s.audit(r, "user.delete", a.EmailAddress, map[string]any{"id": a.ID})
	w.WriteHeader(http.StatusNoContent)
}

// ------------------------------------------------- group addresses (lists)
// e.g. info@nepaler.com delivered to several people, inside or outside the company.

type groupView struct {
	ID      string   `json:"id"`
	Email   string   `json:"email"`
	Title   string   `json:"title"`
	Members []string `json:"members"`
}

type groupInput struct {
	Title   *string  `json:"title"`
	Email   string   `json:"email"`
	Members []string `json:"members"`
}

func recipients(members []string) (map[string]bool, error) {
	m := map[string]bool{}
	for _, x := range members {
		x = strings.ToLower(strings.TrimSpace(x))
		if x == "" {
			continue
		}
		if !emailRe.MatchString(x) {
			return nil, fmt.Errorf("%q is not a valid address", x)
		}
		m[x] = true
	}
	if len(m) == 0 {
		return nil, errors.New("add at least one member")
	}
	return m, nil
}

func (s *Service) listGroups(w http.ResponseWriter, r *http.Request) {
	ls, err := s.st.MailingLists(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := make([]groupView, 0, len(ls))
	for _, l := range ls {
		g := groupView{ID: l.ID, Email: l.EmailAddress, Members: []string{}}
		if l.Description != nil {
			g.Title = *l.Description
		}
		for m, on := range l.Recipients {
			if on {
				g.Members = append(g.Members, m)
			}
		}
		slices.Sort(g.Members)
		out = append(out, g)
	}
	slices.SortFunc(out, func(a, b groupView) int { return strings.Compare(a.Email, b.Email) })
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) createGroup(w http.ResponseWriter, r *http.Request) {
	var in groupInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	d := s.directory(w, r)
	if d == nil {
		return
	}
	addrs, err := parseAddresses(d, []string{in.Email})
	if err != nil || len(addrs) == 0 {
		httpx.Error(w, http.StatusBadRequest, errString(err, "an address is required"))
		return
	}
	if d.FindByAddress(addrs[0].full) != nil {
		httpx.Error(w, http.StatusConflict, addrs[0].full+" is already a personal address")
		return
	}
	rc, err := recipients(in.Members)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	list := map[string]any{"name": addrs[0].local, "domainId": addrs[0].domainID, "recipients": rc}
	if in.Title != nil {
		list["description"] = *in.Title
	}
	id, err := s.st.Create(r.Context(), "x:MailingList", list)
	if err != nil {
		storeError(w, r, "create the group address", "that address is already in use", err)
		return
	}
	s.audit(r, "group.create", addrs[0].full, map[string]any{"members": len(rc)})
	httpx.JSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (s *Service) updateGroup(w http.ResponseWriter, r *http.Request) {
	var in groupInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	patch := map[string]any{}
	if in.Title != nil {
		patch["description"] = *in.Title
	}
	if in.Members != nil {
		rc, err := recipients(in.Members)
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		patch["recipients"] = rc
	}
	if len(patch) == 0 {
		httpx.Error(w, http.StatusBadRequest, "nothing to change")
		return
	}
	id := r.PathValue("id")
	if err := s.st.Update(r.Context(), "x:MailingList", id, patch); err != nil {
		storeError(w, r, "update the group", "that address is already in use", err)
		return
	}
	s.audit(r, "group.update", id, map[string]any{"members": len(in.Members)})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) deleteGroup(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.st.Destroy(r.Context(), "x:MailingList", id); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.audit(r, "group.delete", id, nil)
	w.WriteHeader(http.StatusNoContent)
}

// resetTwoFactor turns off someone's two-step sign-in (lost phone and no
// recovery codes). They sign in with their password and can set it up again.
func (s *Service) resetTwoFactor(w http.ResponseWriter, r *http.Request) {
	_, a := s.target(w, r)
	if a == nil {
		return
	}
	if err := s.auth.ResetTwoFactor(r.Context(), strings.ToLower(a.EmailAddress)); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	_ = s.auth.RevokeAll(r.Context(), a.EmailAddress)
	s.audit(r, "user.2fa.reset", a.EmailAddress, nil)
	w.WriteHeader(http.StatusNoContent)
}

// ------------------------------------------------------------------- domains

type domainView struct {
	Name      string          `json:"name"`
	Health    json.RawMessage `json:"health,omitempty"`
	CheckedAt *time.Time      `json:"checkedAt,omitempty"`
}

func (s *Service) listDomains(w http.ResponseWriter, r *http.Request) {
	names := s.auth.Domains(r.Context())
	out := make([]domainView, 0, len(names))
	for _, n := range names {
		v := domainView{Name: n}
		var t time.Time
		if err := s.db.QueryRow(r.Context(), `SELECT report, checked_at FROM domain_health WHERE domain=$1`, n).
			Scan(&v.Health, &t); err == nil {
			v.CheckedAt = &t
		}
		out = append(out, v)
	}
	slices.SortFunc(out, func(a, b domainView) int { return strings.Compare(a.Name, b.Name) })
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) createDomain(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	name := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(in.Name)), ".")
	if !domainRe.MatchString(name) {
		httpx.Error(w, http.StatusBadRequest, "not a valid domain name")
		return
	}
	if slices.Contains(s.auth.Domains(r.Context()), name) {
		httpx.Error(w, http.StatusConflict, name+" is already hosted here")
		return
	}
	// DKIM keys (Ed25519 + RSA) are generated by Stalwart; their selectors never
	// collide with Zoho's "zmail" selector, so both can sign during migration.
	id, err := s.st.CreateDomain(r.Context(), name, SplitDelivery(r.Context(), name, s.mailHost))
	if err != nil {
		storeError(w, r, "add the domain", "that domain is already added", err)
		return
	}
	// Answer once both keys exist, so the DNS records shown next are complete.
	_, _ = s.zoneWithDKIM(r.Context(), id)
	s.done(r)
	s.audit(r, "domain.create", name, nil)
	w.WriteHeader(http.StatusCreated)
}

func (s *Service) domainDNS(w http.ResponseWriter, r *http.Request) {
	name := strings.ToLower(r.PathValue("name"))
	d := s.directory(w, r)
	if d == nil {
		return
	}
	id := d.DomainID(name)
	if id == "" {
		httpx.Error(w, http.StatusNotFound, "domain is not hosted here")
		return
	}
	rep, err := checkDNS(r.Context(), s.st, id, name, s.mailHost)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.saveHealth(r.Context(), rep)
	httpx.JSON(w, http.StatusOK, rep)
}

func (s *Service) saveHealth(ctx context.Context, rep *DNSReport) {
	b, _ := json.Marshal(rep)
	_, _ = s.db.Exec(ctx, `INSERT INTO domain_health(domain, report, checked_at) VALUES ($1,$2,now())
		ON CONFLICT (domain) DO UPDATE SET report=EXCLUDED.report, checked_at=now()`, rep.Domain, b)
}

func (s *Service) checkAllDomains(ctx context.Context) error {
	d, err := s.auth.Directory(ctx)
	if err != nil {
		return err
	}
	var firstErr error
	for _, dom := range d.Domains {
		rep, err := checkDNS(ctx, s.st, dom.ID, dom.Name, s.mailHost)
		if err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("%s: %w", dom.Name, err)
			}
			continue
		}
		s.saveHealth(ctx, rep)
	}
	return firstErr
}

// ------------------------------------------------------------ system & audit

func (s *Service) system(w http.ResponseWriter, r *http.Request) {
	st, err := s.q.Stats(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	var sessions int
	_ = s.db.QueryRow(r.Context(), `SELECT count(*) FROM sessions WHERE expires_at > now()`).Scan(&sessions)
	httpx.JSON(w, http.StatusOK, map[string]any{"jobs": st, "activeSessions": sessions, "mailHost": s.mailHost})
}

func (s *Service) auditLog(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(r.Context(), `SELECT actor, action, target, detail, ip, created_at
		FROM audit_log ORDER BY created_at DESC LIMIT 200`)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	type entry struct {
		Actor     string          `json:"actor"`
		Action    string          `json:"action"`
		Target    string          `json:"target"`
		Detail    json.RawMessage `json:"detail"`
		IP        string          `json:"ip"`
		CreatedAt time.Time       `json:"createdAt"`
	}
	out := []entry{}
	for rows.Next() {
		var e entry
		if err := rows.Scan(&e.Actor, &e.Action, &e.Target, &e.Detail, &e.IP, &e.CreatedAt); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		out = append(out, e)
	}
	httpx.JSON(w, http.StatusOK, out)
}

func errString(err error, def string) string {
	if err != nil {
		return err.Error()
	}
	return def
}
