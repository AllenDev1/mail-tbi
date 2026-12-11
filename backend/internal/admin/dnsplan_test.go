package admin

import (
	"strings"
	"testing"

	"github.com/AllenDev1/mail-tbi/backend/internal/cloudflare"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

// Zone text as Stalwart 1.x generates it (keys shortened).
const sampleZone = `v1-ed25519-20261211._domainkey.nepaler.com. IN TXT "v=DKIM1; k=ed25519; h=sha256; p=ED25519KEY"
v1-rsa-20261211._domainkey.nepaler.com. IN TXT (
    "v=DKIM1; k=rsa; h=sha256; p=RSAPART1"
    "RSAPART2"
)
nepaler.com. IN TXT "v=spf1 mx -all"
nepaler.com. IN MX 10 mail.thebrilliantideas.com.
_dmarc.nepaler.com. IN TXT "v=DMARC1; p=reject; rua=mailto:postmaster@nepaler.com"
_caldavs._tcp.nepaler.com. IN SRV 0 1 443 mail.thebrilliantideas.com.
_imaps._tcp.nepaler.com. IN SRV 0 1 993 mail.thebrilliantideas.com.
_jmap._tcp.nepaler.com. IN SRV 0 1 443 mail.thebrilliantideas.com.
_pop3s._tcp.nepaler.com. IN SRV 0 1 995 mail.thebrilliantideas.com.
_submissions._tcp.nepaler.com. IN SRV 0 1 465 mail.thebrilliantideas.com.
mta-sts.nepaler.com. IN CNAME mail.thebrilliantideas.com.
_mta-sts.nepaler.com. IN TXT "v=STSv1; id=1"
_smtp._tls.nepaler.com. IN TXT "v=TLSRPTv1; rua=mailto:postmaster@nepaler.com"
autoconfig.nepaler.com. IN CNAME mail.thebrilliantideas.com.
autodiscover.nepaler.com. IN CNAME mail.thebrilliantideas.com.
`

const host = "mail.thebrilliantideas.com"

func byName(plan []Change) map[string]Change {
	m := map[string]Change{}
	for _, c := range plan {
		m[c.Kind+" "+c.Name] = c
	}
	return m
}

func TestPlanSetupOnZohoDomain(t *testing.T) {
	ten := 10
	existing := []cloudflare.Record{
		{ID: "mx1", Type: "MX", Name: "nepaler.com", Content: "mx.zoho.com", Priority: &ten},
		{ID: "spf", Type: "TXT", Name: "nepaler.com", Content: `"v=spf1 include:zohomail.com ~all"`},
		{ID: "zk", Type: "TXT", Name: "zmail._domainkey.nepaler.com", Content: "v=DKIM1; k=rsa; p=ZOHO"},
		{ID: "gv", Type: "TXT", Name: "nepaler.com", Content: "google-site-verification=abc"},
	}
	plan := planSetup(existing, stalwart.ParseZone(sampleZone), "nepaler.com", "nepaler.com", host, "Zoho")
	m := byName(plan)

	if c := m["SPF nepaler.com"]; c.Action != "update" || c.id != "spf" || c.Content != "v=spf1 a:"+host+" include:zohomail.com ~all" {
		t.Fatalf("SPF must be merged in place, keeping Zoho: %+v", c)
	}
	if c := m["DKIM v1-rsa-20261211._domainkey.nepaler.com"]; c.Action != "create" || c.rec.Content != "v=DKIM1; k=rsa; h=sha256; p=RSAPART1RSAPART2" {
		t.Fatalf("RSA DKIM key must be created whole: %+v", c)
	}
	if c := m["DMARC _dmarc.nepaler.com"]; c.Action != "create" || !strings.Contains(c.Content, "p=none") {
		t.Fatalf("DMARC must start in report-only mode, not Stalwart's p=reject: %+v", c)
	}
	if c := m["SRV _imaps._tcp.nepaler.com"]; c.Action != "create" || c.rec.Data == nil || c.rec.Data.Port != 993 || c.rec.Data.Target != host {
		t.Fatalf("IMAP SRV: %+v", c)
	}
	if c := m["AUTOCONFIG autoconfig.nepaler.com"]; c.Action != "create" || c.rec.Proxied == nil || *c.rec.Proxied {
		t.Fatalf("autoconfig CNAME must be DNS-only: %+v", c)
	}
	for _, c := range plan {
		if c.Kind == "MX" {
			t.Fatalf("setup must never touch MX: %+v", c)
		}
		for _, skipped := range []string{"_caldavs", "_jmap", "_pop3s", "mta-sts", "autodiscover"} {
			if strings.HasPrefix(c.Name, skipped) {
				t.Fatalf("%s is not served by this setup and must not be published", c.Name)
			}
		}
	}
	if _, ok := m["SPF "+host]; ok {
		t.Fatal("mail host SPF belongs to the thebrilliantideas.com zone only")
	}
	if !pending(plan) {
		t.Fatal("a fresh domain has pending required records")
	}
}

func TestPlanSetupIsIdempotent(t *testing.T) {
	ten := 10
	existing := []cloudflare.Record{
		{Type: "MX", Name: "nepaler.com", Content: "mx.zoho.com", Priority: &ten},
		{Type: "TXT", Name: "nepaler.com", Content: "v=spf1 include:zohomail.com ~all"},
	}
	zone := stalwart.ParseZone(sampleZone)
	// Apply the first plan to the "zone", then plan again: nothing left to do.
	for _, c := range planSetup(existing, zone, "nepaler.com", "nepaler.com", host, "Zoho") {
		switch c.Action {
		case "create":
			existing = append(existing, c.rec)
		case "update":
			for i := range existing {
				if existing[i].Name == c.rec.Name && strings.HasPrefix(existing[i].Content, "v=spf1") {
					existing[i].Content = c.rec.Content
				}
			}
		}
	}
	again := planSetup(existing, zone, "nepaler.com", "nepaler.com", host, "Zoho")
	for _, c := range again {
		if c.Action != "keep" {
			t.Fatalf("second run should change nothing, got %+v", c)
		}
	}
	if pending(again) {
		t.Fatal("nothing should be pending after setup")
	}
}

func TestPlanSetupEdgeCases(t *testing.T) {
	existing := []cloudflare.Record{
		{Type: "TXT", Name: "thebrilliantideas.com", Content: "v=spf1 include:zohomail.com ~all"},
		{Type: "TXT", Name: "thebrilliantideas.com", Content: "v=spf1 include:_spf.google.com ~all"},
		{Type: "TXT", Name: "_dmarc.thebrilliantideas.com", Content: "v=DMARC1; p=quarantine"},
		{ID: "old", Type: "TXT", Name: "v1-ed25519-20261211._domainkey.thebrilliantideas.com", Content: "v=DKIM1; k=ed25519; p=OLD"},
	}
	zone := stalwart.ParseZone(strings.ReplaceAll(sampleZone, "nepaler.com", "thebrilliantideas.com"))
	m := byName(planSetup(existing, zone, "thebrilliantideas.com", "thebrilliantideas.com", host, "Zoho"))

	if c := m["SPF thebrilliantideas.com"]; c.Action != "skip" || !strings.Contains(c.Note, "2 SPF records") {
		t.Fatalf("two SPF records must be reported, not guessed at: %+v", c)
	}
	if c := m["DMARC _dmarc.thebrilliantideas.com"]; c.Action != "keep" {
		t.Fatalf("an existing DMARC policy must be kept: %+v", c)
	}
	if c := m["DKIM v1-ed25519-20261211._domainkey.thebrilliantideas.com"]; c.Action != "update" || c.id != "old" {
		t.Fatalf("a stale key under our selector is replaced: %+v", c)
	}
	if c := m["SPF "+host]; c.Action != "create" || c.Content != "v=spf1 a -all" {
		t.Fatalf("mail host in this zone gets its own SPF: %+v", c)
	}
}

func TestDefaultSPFKeepsCurrentProvider(t *testing.T) {
	if got := defaultSPF("Zoho", host); got != "v=spf1 a:"+host+" include:zohomail.com ~all" {
		t.Fatal(got)
	}
	if got := defaultSPF("none", host); got != "v=spf1 a:"+host+" ~all" {
		t.Fatal(got)
	}
}

func TestTxtValue(t *testing.T) {
	for in, want := range map[string]string{
		`v=spf1 -all`:            "v=spf1 -all",
		`"v=spf1 -all"`:          "v=spf1 -all",
		`"v=DKIM1; p=AB" "CD"`:   "v=DKIM1; p=ABCD",
		`"say \"hi\""`:           `say "hi"`,
		`  "v=DMARC1; p=none"  `: "v=DMARC1; p=none",
	} {
		if got := txtValue(in); got != want {
			t.Errorf("txtValue(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPlanSetupWithoutDKIMYet(t *testing.T) {
	plan := planSetup(nil, nil, "pixery.com", "pixery.com", host, "none")
	if c := byName(plan)["DKIM _domainkey.pixery.com"]; c.Action != "skip" || c.Note == "" {
		t.Fatalf("missing DKIM keys must be reported: %+v", plan)
	}
	if !pending(plan) {
		t.Fatal("a domain without DKIM is not ready for MX")
	}
}
