package admin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/AllenDev1/mail-tbi/backend/internal/auth"
	"github.com/AllenDev1/mail-tbi/backend/internal/cloudflare"
	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

// One-click domain setup through the Cloudflare API.
//
//   - Set up: hosts the domain here and publishes DKIM, merged SPF, DMARC,
//     auto-discovery and TLS-reporting records. Never touches MX, so it is
//     safe while the domain's mail is still received by Zoho or others.
//   - Switch MX: saves the current MX records, points MX here, and turns off
//     split delivery. Undo restores the saved records.

// UseCloudflare enables the Cloudflare integration (nil disables it).
func (s *Service) UseCloudflare(c *cloudflare.Client) { s.cf = c }

var errNoCloudflare = errors.New("Cloudflare is not connected: set CLOUDFLARE_API_TOKEN on the server")

type zoneView struct {
	Name   string `json:"name"`
	Status string `json:"status"` // Cloudflare zone status: active, pending, ...
	Hosted bool   `json:"hosted"` // already a mail domain here
}

func (s *Service) cloudflareZones(w http.ResponseWriter, r *http.Request) {
	out := struct {
		Connected bool       `json:"connected"`
		Zones     []zoneView `json:"zones"`
		Error     string     `json:"error,omitempty"`
	}{Zones: []zoneView{}}
	if s.cf == nil {
		httpx.JSON(w, http.StatusOK, out)
		return
	}
	out.Connected = true
	zones, err := s.cf.Zones(r.Context())
	if err != nil {
		out.Error = err.Error()
		httpx.JSON(w, http.StatusOK, out)
		return
	}
	hosted := s.auth.Domains(r.Context())
	for _, z := range zones {
		out.Zones = append(out.Zones, zoneView{Name: z.Name, Status: z.Status, Hosted: slices.Contains(hosted, strings.ToLower(z.Name))})
	}
	slices.SortFunc(out.Zones, func(a, b zoneView) int { return strings.Compare(a.Name, b.Name) })
	httpx.JSON(w, http.StatusOK, out)
}

// zoneOf finds the Cloudflare zone holding domain and loads its records.
func (s *Service) zoneOf(ctx context.Context, domain string) (*cloudflare.Zone, []cloudflare.Record, error) {
	if s.cf == nil {
		return nil, nil, errNoCloudflare
	}
	zones, err := s.cf.Zones(ctx)
	if err != nil {
		return nil, nil, err
	}
	z := cloudflare.ZoneFor(zones, domain)
	if z == nil {
		return nil, nil, fmt.Errorf("%s is not in the connected Cloudflare account", domain)
	}
	recs, err := s.cf.Records(ctx, z.ID)
	if err != nil {
		return nil, nil, err
	}
	return z, recs, nil
}

func domainParam(r *http.Request) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(r.PathValue("name"))), ".")
}

// apply carries out a plan; failures are reported per record, not fatal.
func (s *Service) apply(ctx context.Context, zoneID string, plan []Change) []Change {
	for i := range plan {
		c := &plan[i]
		var err error
		switch c.Action {
		case "create":
			_, err = s.cf.CreateRecord(ctx, zoneID, c.rec)
		case "update":
			_, err = s.cf.UpdateRecord(ctx, zoneID, c.id, c.rec)
		case "delete":
			err = s.cf.DeleteRecord(ctx, zoneID, c.id)
		}
		if err != nil {
			c.Action, c.Note = "failed", err.Error()
		}
	}
	return plan
}

func changed(plan []Change) []Change {
	out := []Change{}
	for _, c := range plan {
		if c.Action != "keep" {
			out = append(out, c)
		}
	}
	return out
}

func cfStatus(err error) int {
	var api *cloudflare.APIError
	if errors.As(err, &api) || errors.Is(err, errNoCloudflare) {
		return http.StatusBadGateway
	}
	return http.StatusBadRequest
}

func (s *Service) setupDomain(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := domainParam(r)
	if !domainRe.MatchString(name) {
		httpx.Error(w, http.StatusBadRequest, "not a valid domain name")
		return
	}
	zone, existing, err := s.zoneOf(ctx, name)
	if err != nil {
		httpx.Error(w, cfStatus(err), err.Error())
		return
	}
	d := s.directory(w, r)
	if d == nil {
		return
	}
	provider := providerOf(mxHosts(mxRecords(existing, name)))
	id, created := d.DomainID(name), false
	if id == "" {
		relay := provider != "none" && !s.isMailHost(mxRecords(existing, name))
		if id, err = s.st.CreateDomain(ctx, name, relay); err != nil {
			httpx.Error(w, http.StatusBadRequest, "could not add domain: "+err.Error())
			return
		}
		created = true
		s.done(r)
	}
	zoneText, err := s.zoneWithDKIM(ctx, id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	plan := s.apply(ctx, zone.ID, planSetup(existing, stalwart.ParseZone(zoneText), name, strings.ToLower(zone.Name), s.mailHost, provider))
	s.audit(r, "domain.setup", name, map[string]any{"hostedNow": created, "changes": changed(plan)})
	httpx.JSON(w, http.StatusOK, map[string]any{"created": created, "changes": plan})
}

// zoneWithDKIM returns Stalwart's zone for a domain, waiting briefly for its
// DKIM keys (Ed25519 and RSA), which Stalwart generates one after the other in
// the background right after a domain is created.
func (s *Service) zoneWithDKIM(ctx context.Context, id string) (string, error) {
	const keys = 2
	deadline := time.Now().Add(20 * time.Second)
	for {
		z, err := s.st.DomainZone(ctx, id)
		if err != nil || strings.Count(z, "._domainkey.") >= keys || time.Now().After(deadline) {
			return z, err
		}
		select {
		case <-ctx.Done():
			return z, ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func mxHosts(rs []cloudflare.Record) []string {
	var out []string
	for _, r := range rs {
		out = append(out, strings.TrimSuffix(strings.ToLower(r.Content), "."))
	}
	return out
}

func (s *Service) isMailHost(rs []cloudflare.Record) bool {
	return slices.Contains(mxHosts(rs), s.mailHost)
}

type mxPreview struct {
	Domain   string   `json:"domain"`
	Current  []string `json:"current"` // "10 mx.zoho.com"
	Target   string   `json:"target"`
	Live     bool     `json:"live"` // MX points only here
	Provider string   `json:"currentProvider"`
	Warnings []string `json:"warnings"`
	CanUndo  bool     `json:"canUndo"`

	hosted   string // Stalwart domain id, "" when not hosted
	zoneID   string
	existing []cloudflare.Record
}

func (s *Service) mxState(ctx context.Context, d *stalwart.Directory, name string) (*mxPreview, error) {
	zone, existing, err := s.zoneOf(ctx, name)
	if err != nil {
		return nil, err
	}
	mx := mxRecords(existing, name)
	p := &mxPreview{Domain: name, Current: []string{}, Target: "10 " + s.mailHost, Warnings: []string{},
		hosted: d.DomainID(name), zoneID: zone.ID, existing: existing}
	for _, r := range mx {
		p.Current = append(p.Current, fmt.Sprintf("%d %s", prio(r), r.Content))
	}
	p.Provider = providerOf(mxHosts(mx))
	p.Live = len(mx) == 1 && s.isMailHost(mx)
	var restored *bool
	err = s.db.QueryRow(ctx, `SELECT restored_at IS NOT NULL FROM dns_snapshots WHERE domain=$1 AND kind='mx'
		ORDER BY created_at DESC LIMIT 1`, name).Scan(&restored)
	p.CanUndo = err == nil && restored != nil && !*restored
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	if p.hosted == "" {
		p.Warnings = append(p.Warnings, "This domain is not set up yet. Run Set up first.")
		return p, nil
	}
	if !p.Live {
		zoneText, err := s.st.DomainZone(ctx, p.hosted)
		if err != nil {
			return nil, err
		}
		if pending(planSetup(existing, stalwart.ParseZone(zoneText), name, strings.ToLower(zone.Name), s.mailHost, p.Provider)) {
			p.Warnings = append(p.Warnings, "DKIM, SPF or DMARC is not published yet. Run Set up first, or mail you send may land in spam.")
		}
		n, err := s.addressesOn(ctx, d, name)
		if err != nil {
			return nil, err
		}
		if n == 0 {
			p.Warnings = append(p.Warnings, fmt.Sprintf("No mailbox, alias or group uses @%s yet, so all mail sent to it would be rejected. Add people first.", name))
		}
		if p.Provider != "none" && !s.isMailHost(mx) {
			p.Warnings = append(p.Warnings, fmt.Sprintf("Mail for %s currently goes to %s. After switching, run scripts/migrate-mailbox.sh again for each mailbox to copy what arrived there in the meantime.", name, p.Provider))
		}
	}
	return p, nil
}

func prio(r cloudflare.Record) int {
	if r.Priority != nil {
		return *r.Priority
	}
	return 0
}

// addressesOn counts mailboxes, aliases and group addresses on a domain
// (the API's own service account excluded).
func (s *Service) addressesOn(ctx context.Context, d *stalwart.Directory, domain string) (int, error) {
	n := 0
	for i := range d.Accounts {
		for _, a := range d.Addresses(&d.Accounts[i]) {
			if strings.HasSuffix(a, "@"+domain) && a != s.serviceUser {
				n++
			}
		}
	}
	lists, err := s.st.MailingLists(ctx)
	if err != nil {
		return 0, err
	}
	for _, l := range lists {
		if strings.HasSuffix(strings.ToLower(l.EmailAddress), "@"+domain) {
			n++
		}
	}
	return n, nil
}

func (s *Service) mxPreview(w http.ResponseWriter, r *http.Request) {
	d := s.directory(w, r)
	if d == nil {
		return
	}
	p, err := s.mxState(r.Context(), d, domainParam(r))
	if err != nil {
		httpx.Error(w, cfStatus(err), err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

func (s *Service) mxSwitch(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := domainParam(r)
	d := s.directory(w, r)
	if d == nil {
		return
	}
	p, err := s.mxState(ctx, d, name)
	if err != nil {
		httpx.Error(w, cfStatus(err), err.Error())
		return
	}
	if p.hosted == "" {
		httpx.Error(w, http.StatusConflict, "set up the domain before switching its mail here")
		return
	}
	if p.Live {
		httpx.JSON(w, http.StatusOK, map[string]any{"changes": []Change{}})
		return
	}
	mx := mxRecords(p.existing, name)
	var others []cloudflare.Record
	for _, m := range mx {
		if !strings.EqualFold(strings.TrimSuffix(m.Content, "."), s.mailHost) {
			others = append(others, m)
		}
	}
	if len(others) > 0 {
		b, _ := json.Marshal(others)
		if _, err := s.db.Exec(ctx, `INSERT INTO dns_snapshots(domain, kind, records, created_by) VALUES ($1,'mx',$2,$3)`,
			name, b, auth.FromContext(ctx).Login); err != nil {
			httpx.Internal(w, r, err)
			return
		}
	}
	// Add the new MX before removing the old ones, so the domain is never without one.
	var plan []Change
	if !s.isMailHost(mx) {
		ten := 10
		c := s.apply(ctx, p.zoneID, []Change{{Action: "create", Kind: "MX", Type: "MX", Name: name, Content: "10 " + s.mailHost,
			rec: cloudflare.Record{Type: "MX", Name: name, Content: s.mailHost, Priority: &ten}}})
		if c[0].Action == "failed" {
			httpx.Error(w, http.StatusBadGateway, "could not add the new MX record: "+c[0].Note)
			return
		}
		plan = append(plan, c...)
	}
	var del []Change
	for _, o := range others {
		del = append(del, Change{Action: "delete", Kind: "MX", Type: "MX", Name: name, Content: fmt.Sprintf("%d %s", prio(o), o.Content), id: o.ID})
	}
	plan = append(plan, s.apply(ctx, p.zoneID, del)...)
	if err := s.st.SetDomainRelaying(ctx, p.hosted, false); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.audit(r, "domain.mx.switch", name, map[string]any{"previous": p.Current, "changes": plan})
	httpx.JSON(w, http.StatusOK, map[string]any{"changes": plan})
}

func (s *Service) mxUndo(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := domainParam(r)
	d := s.directory(w, r)
	if d == nil {
		return
	}
	var (
		snapID int64
		raw    []byte
	)
	err := s.db.QueryRow(ctx, `SELECT id, records FROM dns_snapshots WHERE domain=$1 AND kind='mx' AND restored_at IS NULL
		ORDER BY created_at DESC LIMIT 1`, name).Scan(&snapID, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "there is no earlier MX setting to restore")
		return
	} else if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	var saved []cloudflare.Record
	if err := json.Unmarshal(raw, &saved); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	zone, existing, err := s.zoneOf(ctx, name)
	if err != nil {
		httpx.Error(w, cfStatus(err), err.Error())
		return
	}
	mx := mxRecords(existing, name)
	var plan []Change
	for _, o := range saved {
		if slices.ContainsFunc(mx, func(m cloudflare.Record) bool {
			return strings.EqualFold(m.Content, o.Content) && prio(m) == prio(o)
		}) {
			continue
		}
		p := prio(o)
		plan = append(plan, Change{Action: "create", Kind: "MX", Type: "MX", Name: name, Content: fmt.Sprintf("%d %s", p, o.Content),
			rec: cloudflare.Record{Type: "MX", Name: name, Content: o.Content, Priority: &p, Comment: o.Comment}})
	}
	plan = s.apply(ctx, zone.ID, plan)
	if slices.ContainsFunc(plan, func(c Change) bool { return c.Action == "failed" }) {
		httpx.JSON(w, http.StatusBadGateway, map[string]any{"error": "could not restore every MX record; nothing was removed", "changes": plan})
		return
	}
	var del []Change
	for _, m := range mx {
		if strings.EqualFold(strings.TrimSuffix(m.Content, "."), s.mailHost) {
			del = append(del, Change{Action: "delete", Kind: "MX", Type: "MX", Name: name, Content: fmt.Sprintf("%d %s", prio(m), m.Content), id: m.ID})
		}
	}
	plan = append(plan, s.apply(ctx, zone.ID, del)...)
	if id := d.DomainID(name); id != "" {
		if err := s.st.SetDomainRelaying(ctx, id, true); err != nil {
			httpx.Internal(w, r, err)
			return
		}
	}
	_, _ = s.db.Exec(ctx, `UPDATE dns_snapshots SET restored_at=now() WHERE id=$1`, snapID)
	s.audit(r, "domain.mx.undo", name, map[string]any{"changes": plan})
	httpx.JSON(w, http.StatusOK, map[string]any{"changes": plan})
}
