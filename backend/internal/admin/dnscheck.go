package admin

import (
	"context"
	"fmt"
	"net"
	"slices"
	"strings"
	"time"

	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

// Check is one DNS record the domain should publish, compared with what it publishes now.
type Check struct {
	Kind     string   `json:"kind"` // MX | SPF | DKIM | DMARC | OTHER
	Type     string   `json:"type"` // DNS record type
	Name     string   `json:"name"` // record name
	Expected string   `json:"expected"`
	Found    []string `json:"found"`
	Status   string   `json:"status"` // ok | missing | mismatch | optional
	Note     string   `json:"note,omitempty"`
	Required bool     `json:"required"`
}

type DNSReport struct {
	Domain       string    `json:"domain"`
	Provider     string    `json:"currentProvider"` // who receives mail now, from MX
	ReceivingNow bool      `json:"receivingHere"`
	Checks       []Check   `json:"checks"`
	OK           bool      `json:"ok"`
	CheckedAt    time.Time `json:"checkedAt"`
}

var resolver = &net.Resolver{}

// checkDNS compares a domain's live DNS against what this mail server needs,
// preserving existing senders (Zoho, Google, ...) in the SPF record.
func checkDNS(ctx context.Context, st *stalwart.Client, domainID, domain, mailHost string) (*DNSReport, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	mailHost = strings.TrimSuffix(strings.ToLower(mailHost), ".")
	rep := &DNSReport{Domain: domain, CheckedAt: time.Now().UTC()}

	// --- MX
	mxs, _ := resolver.LookupMX(ctx, domain)
	var mxHosts []string
	for _, m := range mxs {
		mxHosts = append(mxHosts, strings.TrimSuffix(strings.ToLower(m.Host), "."))
	}
	rep.Provider = providerOf(mxHosts)
	rep.ReceivingNow = slices.Contains(mxHosts, mailHost)
	mx := Check{Kind: "MX", Type: "MX", Name: domain, Expected: "10 " + mailHost, Found: mxHosts, Required: true}
	switch {
	case rep.ReceivingNow && len(mxHosts) == 1:
		mx.Status = "ok"
	case rep.ReceivingNow:
		mx.Status, mx.Note = "mismatch", "other MX hosts are still listed; remove them after migration"
	case len(mxHosts) == 0:
		mx.Status = "missing"
	default:
		mx.Status = "mismatch"
		mx.Note = "mail for this domain is still delivered to " + rep.Provider + ". Switch MX only at cut-over (see docs/MIGRATION.md)."
	}
	rep.Checks = append(rep.Checks, mx)

	// --- SPF: keep every existing sender, add this server.
	txts, _ := resolver.LookupTXT(ctx, domain)
	var spf string
	for _, t := range txts {
		if strings.HasPrefix(strings.ToLower(t), "v=spf1") {
			spf = t
		}
	}
	wantSPF := mergeSPF(spf, mailHost)
	if spf == "" {
		wantSPF = defaultSPF(rep.Provider, mailHost)
	}
	sc := Check{Kind: "SPF", Type: "TXT", Name: domain, Expected: wantSPF, Required: true}
	if spf != "" {
		sc.Found = []string{spf}
	}
	switch {
	case spf == "":
		sc.Status = "missing"
	case spfAuthorizes(spf, mailHost):
		sc.Status = "ok"
	default:
		sc.Status = "mismatch"
		sc.Note = "existing senders are kept; this only adds the new server"
	}
	rep.Checks = append(rep.Checks, sc)

	// --- DMARC
	dmarcName := "_dmarc." + domain
	dtx, _ := resolver.LookupTXT(ctx, dmarcName)
	dc := Check{Kind: "DMARC", Type: "TXT", Name: dmarcName,
		Expected: "v=DMARC1; p=none; rua=mailto:postmaster@" + domain + "; adkim=r; aspf=r", Required: true}
	for _, t := range dtx {
		if strings.HasPrefix(strings.ToUpper(t), "V=DMARC1") {
			dc.Found = append(dc.Found, t)
		}
	}
	if len(dc.Found) > 0 {
		dc.Status = "ok"
		dc.Note = "start with p=none, move to p=quarantine once reports show all senders pass"
	} else {
		dc.Status = "missing"
	}
	rep.Checks = append(rep.Checks, dc)

	// --- DKIM and optional records, as Stalwart wants them.
	zone, err := st.DomainZone(ctx, domainID)
	if err != nil {
		return nil, err
	}
	for _, r := range stalwart.ParseZone(zone) {
		name := strings.TrimSuffix(strings.ToLower(r.Name), ".")
		typ := strings.ToUpper(r.Type)
		switch {
		case typ == "MX", typ == "TXT" && name == domain, typ == "TXT" && name == dmarcName:
			continue // handled above with migration-aware logic
		case typ == "TXT" && strings.Contains(name, "._domainkey."):
			found, _ := resolver.LookupTXT(ctx, name)
			c := Check{Kind: "DKIM", Type: "TXT", Name: name, Expected: r.Content, Found: found, Required: true}
			c.Status = "missing"
			for _, f := range found {
				if normalizeTXT(f) == normalizeTXT(r.Content) {
					c.Status = "ok"
				} else if c.Status == "missing" {
					c.Status = "mismatch"
				}
			}
			rep.Checks = append(rep.Checks, c)
		default:
			if _, ok := published(r, domain); !ok {
				continue // not served by this setup (see published)
			}
			found := lookupAny(ctx, typ, name)
			c := Check{Kind: "OTHER", Type: typ, Name: name, Expected: r.Content, Found: found, Status: "optional",
				Note: "lets mail apps find their settings, or enables TLS reports"}
			if len(found) > 0 {
				c.Status = "ok"
			}
			rep.Checks = append(rep.Checks, c)
		}
	}

	rep.OK = true
	for _, c := range rep.Checks {
		if c.Required && c.Status != "ok" {
			rep.OK = false
		}
	}
	return rep, nil
}

// lookupAny returns what a name publishes for one record type (best effort).
func lookupAny(ctx context.Context, typ, name string) []string {
	var out []string
	switch typ {
	case "TXT":
		out, _ = resolver.LookupTXT(ctx, name)
	case "CNAME":
		if c, err := resolver.LookupCNAME(ctx, name); err == nil && !strings.EqualFold(strings.TrimSuffix(c, "."), name) {
			out = []string{strings.TrimSuffix(c, ".")}
		}
	case "SRV":
		if _, srvs, err := resolver.LookupSRV(ctx, "", "", name); err == nil {
			for _, s := range srvs {
				out = append(out, fmt.Sprintf("%d %d %d %s", s.Priority, s.Weight, s.Port, strings.TrimSuffix(s.Target, ".")))
			}
		}
	}
	return out
}

func providerOf(mx []string) string {
	j := strings.Join(mx, " ")
	switch {
	case len(mx) == 0:
		return "none"
	case strings.Contains(j, "zoho."):
		return "Zoho"
	case strings.Contains(j, "google.com") || strings.Contains(j, "googlemail.com"):
		return "Google Workspace"
	case strings.Contains(j, "outlook.com"):
		return "Microsoft 365"
	default:
		return mx[0]
	}
}

func spfAuthorizes(spf, mailHost string) bool {
	for _, t := range strings.Fields(strings.ToLower(spf)) {
		if t == "a:"+mailHost || t == "+a:"+mailHost {
			return true
		}
	}
	return false
}

// mergeSPF adds a:<mailHost> to an existing SPF record without dropping any
// other mechanism (e.g. include:zohomail.com for apps sending through Zoho SMTP).
func mergeSPF(existing, mailHost string) string {
	if existing == "" {
		return "v=spf1 a:" + mailHost + " ~all"
	}
	if spfAuthorizes(existing, mailHost) {
		return existing
	}
	f := strings.Fields(existing)
	out := append([]string{f[0], "a:" + mailHost}, f[1:]...)
	return strings.Join(out, " ")
}

func normalizeTXT(s string) string {
	return strings.NewReplacer(" ", "", "\"", "", "\t", "").Replace(s)
}
