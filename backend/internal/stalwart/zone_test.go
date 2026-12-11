package stalwart

import "testing"

// Captured from Stalwart 1.2.4 (Domain.dnsZoneFile).
const sampleZone = `v1-ed25519-20261211._domainkey.nepaler.test. IN TXT "v=DKIM1; k=ed25519; h=sha256; p=FsH0kSIq6VXKZpYJXrwxH93IoK8sRqO+SX/kL2k8BJE="
v1-rsa-20261211._domainkey.nepaler.test. IN TXT (
    "v=DKIM1; k=rsa; h=sha256; p=MIIBIjANBgkq"
    "gJb8qvVPw9ShOhVN"
)
nepaler.test. IN TXT "v=spf1 mx -all"
nepaler.test. IN MX 10 mail.tbi.test.
_dmarc.nepaler.test. IN TXT "v=DMARC1; p=reject; rua=mailto:postmaster@nepaler.test"
_imaps._tcp.nepaler.test. IN SRV 0 1 993 mail.tbi.test.
autoconfig.nepaler.test. IN CNAME mail.tbi.test.
`

func TestParseZone(t *testing.T) {
	recs := ParseZone(sampleZone)
	if len(recs) != 7 {
		t.Fatalf("got %d records: %+v", len(recs), recs)
	}
	want := map[int]DNSRecord{
		0: {"v1-ed25519-20261211._domainkey.nepaler.test", "TXT", "v=DKIM1; k=ed25519; h=sha256; p=FsH0kSIq6VXKZpYJXrwxH93IoK8sRqO+SX/kL2k8BJE="},
		1: {"v1-rsa-20261211._domainkey.nepaler.test", "TXT", "v=DKIM1; k=rsa; h=sha256; p=MIIBIjANBgkqgJb8qvVPw9ShOhVN"},
		3: {"nepaler.test", "MX", "10 mail.tbi.test."},
		5: {"_imaps._tcp.nepaler.test", "SRV", "0 1 993 mail.tbi.test."},
	}
	for i, w := range want {
		if recs[i] != w {
			t.Errorf("record %d = %+v, want %+v", i, recs[i], w)
		}
	}
}

func TestDirectoryAddresses(t *testing.T) {
	d := NewDirectory(
		[]Domain{{ID: "b", Name: "tbi.test"}, {ID: "c", Name: "nepaler.test"}},
		[]Account{{ID: "x", EmailAddress: "alice@tbi.test", Aliases: map[string]Alias{
			"10": {Name: "late", DomainID: "b", Enable: true},
			"0":  {Name: "alice", DomainID: "c", Enable: true},
			"1":  {Name: "off", DomainID: "c", Enable: false},
		}}},
	)
	got := d.Addresses(&d.Accounts[0])
	want := []string{"alice@tbi.test", "alice@nepaler.test", "late@tbi.test"}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	if a := d.FindByAddress("ALICE@nepaler.test"); a == nil || a.ID != "x" {
		t.Fatal("alias lookup failed")
	}
	if d.FindByAddress("off@nepaler.test") != nil {
		t.Fatal("disabled alias must not resolve")
	}
}

func TestTrustedSources(t *testing.T) {
	if got := TrustedSources("172.30.0.10"); len(got) != 1 || !got["172.30.0.10/32"] {
		t.Fatalf("v4: %v", got)
	}
	if got := TrustedSources("fd00::10"); len(got) != 1 || !got["fd00::10/128"] {
		t.Fatalf("v6: %v", got)
	}
	if got := TrustedSources(""); !got["172.16.0.0/12"] {
		t.Fatalf("fallback: %v", got)
	}
}
