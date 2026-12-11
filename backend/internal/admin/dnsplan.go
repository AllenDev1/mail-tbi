package admin

import (
	"context"
	"fmt"
	"net"
	"slices"
	"strings"

	"github.com/AllenDev1/mail-tbi/backend/internal/cloudflare"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

// Change is one step of a DNS setup: what was (or would be) done to one record.
type Change struct {
	Action  string `json:"action"` // create | update | delete | keep | skip
	Kind    string `json:"kind"`   // DKIM | SPF | DMARC | MX | SRV | TLSRPT | AUTOCONFIG
	Type    string `json:"type"`
	Name    string `json:"name"`
	Content string `json:"content"`
	Note    string `json:"note,omitempty"`

	id  string            // existing record (update/delete)
	rec cloudflare.Record // record to send (create/update)
}

// published lists the optional records from Stalwart's zone that this setup
// actually serves. Others are left out on purpose:
//   - _jmap/_caldavs/_carddavs SRV: Nginx does not route those services;
//   - _pop3s SRV: POP3 (995) is not exposed;
//   - mta-sts, autodiscover, ua-auto-config: need an HTTPS certificate for
//     every domain (only the mail host has one).
//
// autoconfig.<domain> works over plain HTTP (Thunderbird), which Nginx serves.
func published(r stalwart.DNSRecord, domain string) (kind string, ok bool) {
	name := strings.TrimSuffix(strings.ToLower(r.Name), ".")
	switch {
	case strings.EqualFold(r.Type, "SRV") && (name == "_imaps._tcp."+domain || name == "_submissions._tcp."+domain):
		return "SRV", true
	case strings.EqualFold(r.Type, "TXT") && name == "_smtp._tls."+domain:
		return "TLSRPT", true
	case strings.EqualFold(r.Type, "CNAME") && name == "autoconfig."+domain:
		return "AUTOCONFIG", true
	}
	return "", false
}

// defaultSPF is the SPF record for a domain that has none yet. It also
// authorizes the provider that receives the domain's mail today, so its
// outgoing mail keeps passing.
func defaultSPF(provider, mailHost string) string {
	inc := map[string]string{
		"Zoho":             " include:zohomail.com",
		"Google Workspace": " include:_spf.google.com",
		"Microsoft 365":    " include:spf.protection.outlook.com",
	}[provider]
	return "v=spf1 a:" + mailHost + inc + " ~all"
}

// txtValue turns Cloudflare TXT content into its value: `"a" "b"` -> `ab`.
func txtValue(content string) string {
	c := strings.TrimSpace(content)
	if !strings.HasPrefix(c, `"`) {
		return c
	}
	var b strings.Builder
	in := false
	for i := 0; i < len(c); i++ {
		switch ch := c[i]; {
		case ch == '\\' && in && i+1 < len(c):
			i++
			b.WriteByte(c[i])
		case ch == '"':
			in = !in
		case in:
			b.WriteByte(ch)
		}
	}
	return b.String()
}

func recordsAt(existing []cloudflare.Record, name, typ string) []cloudflare.Record {
	var out []cloudflare.Record
	for _, r := range existing {
		if strings.EqualFold(strings.TrimSuffix(r.Name, "."), name) && (typ == "" || strings.EqualFold(r.Type, typ)) {
			out = append(out, r)
		}
	}
	return out
}

func withPrefix(rs []cloudflare.Record, prefix string) []cloudflare.Record {
	var out []cloudflare.Record
	for _, r := range rs {
		if strings.HasPrefix(strings.ToLower(txtValue(r.Content)), strings.ToLower(prefix)) {
			out = append(out, r)
		}
	}
	return out
}

func txt(name, value string) cloudflare.Record {
	return cloudflare.Record{Type: "TXT", Name: name, Content: value}
}

// planSetup works out the changes that make a Cloudflare zone ready for this
// mail server, without touching MX. It only adds or merges:
//   - DKIM: created, or updated when the selector exists with another key;
//   - SPF: merged into the existing record (Zoho etc. stay authorized);
//   - DMARC, TLS reporting, SRV, autoconfig: created only when absent.
func planSetup(existing []cloudflare.Record, zone []stalwart.DNSRecord, domain, zoneName, mailHost, provider string) []Change {
	var out []Change
	add := func(c Change) { out = append(out, c) }

	// DKIM keys, exactly as Stalwart signs with them.
	dkim := 0
	for _, r := range zone {
		name := strings.TrimSuffix(strings.ToLower(r.Name), ".")
		if !strings.EqualFold(r.Type, "TXT") || !strings.Contains(name, "._domainkey.") {
			continue
		}
		have := recordsAt(existing, name, "TXT")
		dkim++
		c := Change{Kind: "DKIM", Type: "TXT", Name: name, Content: r.Content, rec: txt(name, r.Content)}
		switch {
		case slices.ContainsFunc(have, func(h cloudflare.Record) bool { return normalizeTXT(txtValue(h.Content)) == normalizeTXT(r.Content) }):
			c.Action = "keep"
		case len(have) > 0:
			c.Action, c.id, c.Note = "update", have[0].ID, "replaces a different key with the same selector"
		default:
			c.Action = "create"
		}
		add(c)
	}

	if dkim == 0 {
		add(Change{Action: "skip", Kind: "DKIM", Type: "TXT", Name: "_domainkey." + domain,
			Note: "the mail server has not generated DKIM keys yet; run Set up again in a minute"})
	}

	// SPF on the domain itself.
	spfs := withPrefix(recordsAt(existing, domain, "TXT"), "v=spf1")
	switch {
	case len(spfs) == 0:
		v := defaultSPF(provider, mailHost)
		add(Change{Action: "create", Kind: "SPF", Type: "TXT", Name: domain, Content: v, rec: txt(domain, v)})
	case len(spfs) > 1:
		add(Change{Action: "skip", Kind: "SPF", Type: "TXT", Name: domain, Content: txtValue(spfs[0].Content),
			Note: fmt.Sprintf("%d SPF records found, which makes SPF fail; merge them into one by hand", len(spfs))})
	case spfAuthorizes(txtValue(spfs[0].Content), mailHost):
		add(Change{Action: "keep", Kind: "SPF", Type: "TXT", Name: domain, Content: txtValue(spfs[0].Content)})
	default:
		v := mergeSPF(txtValue(spfs[0].Content), mailHost)
		add(Change{Action: "update", Kind: "SPF", Type: "TXT", Name: domain, Content: v, id: spfs[0].ID, rec: txt(domain, v),
			Note: "existing senders are kept; this server is added"})
	}

	// SPF for the mail host's own name (used for HELO checks), when it lives in this zone.
	if mailHost == zoneName || strings.HasSuffix(mailHost, "."+zoneName) {
		at := recordsAt(existing, mailHost, "")
		switch {
		case len(withPrefix(recordsAt(existing, mailHost, "TXT"), "v=spf1")) > 0:
			add(Change{Action: "keep", Kind: "SPF", Type: "TXT", Name: mailHost, Content: "v=spf1 a -all"})
		case slices.ContainsFunc(at, func(r cloudflare.Record) bool { return strings.EqualFold(r.Type, "CNAME") }):
			add(Change{Action: "skip", Kind: "SPF", Type: "TXT", Name: mailHost, Note: "the mail host is a CNAME; it needs its own A record"})
		default:
			add(Change{Action: "create", Kind: "SPF", Type: "TXT", Name: mailHost, Content: "v=spf1 a -all", rec: txt(mailHost, "v=spf1 a -all")})
		}
	}

	// DMARC: never replace an existing policy.
	dmarcName := "_dmarc." + domain
	if d := withPrefix(recordsAt(existing, dmarcName, "TXT"), "v=DMARC1"); len(d) > 0 {
		add(Change{Action: "keep", Kind: "DMARC", Type: "TXT", Name: dmarcName, Content: txtValue(d[0].Content)})
	} else {
		v := "v=DMARC1; p=none; rua=mailto:postmaster@" + domain + "; adkim=r; aspf=r"
		add(Change{Action: "create", Kind: "DMARC", Type: "TXT", Name: dmarcName, Content: v, rec: txt(dmarcName, v),
			Note: "starts in report-only mode; tighten to p=quarantine once reports are clean"})
	}

	// Auto-discovery and TLS reporting: add when nothing is there yet.
	for _, r := range zone {
		kind, ok := published(r, domain)
		if !ok {
			continue
		}
		name := strings.TrimSuffix(strings.ToLower(r.Name), ".")
		c := Change{Kind: kind, Type: strings.ToUpper(r.Type), Name: name, Content: r.Content}
		have := recordsAt(existing, name, "")
		switch kind {
		case "TLSRPT":
			have = withPrefix(recordsAt(existing, name, "TXT"), "v=TLSRPTv1")
			c.rec = txt(name, r.Content)
		case "SRV":
			var srv cloudflare.SRVData
			if _, err := fmt.Sscanf(r.Content, "%d %d %d %s", &srv.Priority, &srv.Weight, &srv.Port, &srv.Target); err != nil {
				continue
			}
			srv.Target = strings.TrimSuffix(srv.Target, ".")
			c.Content = fmt.Sprintf("%d %d %d %s", srv.Priority, srv.Weight, srv.Port, srv.Target)
			c.rec = cloudflare.Record{Type: "SRV", Name: name, Data: &srv}
		case "AUTOCONFIG":
			target := strings.TrimSuffix(r.Content, ".")
			c.Content = target
			no := false
			c.rec = cloudflare.Record{Type: "CNAME", Name: name, Content: target, Proxied: &no}
		}
		if len(have) > 0 {
			c.Action, c.Note = "keep", "already present; left unchanged"
		} else {
			c.Action = "create"
		}
		add(c)
	}
	return out
}

// pending reports whether a setup plan still has required work (DKIM/SPF/DMARC).
func pending(plan []Change) bool {
	return slices.ContainsFunc(plan, func(c Change) bool {
		required := c.Kind == "DKIM" || c.Kind == "SPF" || c.Kind == "DMARC"
		return required && (c.Action == "create" || c.Action == "update" || c.Kind == "DKIM" && c.Action == "skip")
	})
}

// mxRecords returns the domain's MX records in the zone.
func mxRecords(existing []cloudflare.Record, domain string) []cloudflare.Record {
	return recordsAt(existing, domain, "MX")
}

// SplitDelivery reports whether a domain's mail is still received by another
// server, in which case our users' mail to its unknown addresses must be
// relayed there instead of being rejected.
func SplitDelivery(ctx context.Context, domain, mailHost string) bool {
	mxs, err := net.DefaultResolver.LookupMX(ctx, domain)
	if err != nil || len(mxs) == 0 {
		return false
	}
	for _, m := range mxs {
		if strings.EqualFold(strings.TrimSuffix(m.Host, "."), mailHost) {
			return false
		}
	}
	return true
}
