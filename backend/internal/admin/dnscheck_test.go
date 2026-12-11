package admin

import "testing"

func TestMergeSPFKeepsExistingSenders(t *testing.T) {
	host := "mail.thebrilliantideas.com"
	cases := map[string]string{
		"": "v=spf1 a:mail.thebrilliantideas.com ~all",
		"v=spf1 include:zohomail.com include:_spf.google.com ~all":      "v=spf1 a:mail.thebrilliantideas.com include:zohomail.com include:_spf.google.com ~all",
		"v=spf1 a:mail.thebrilliantideas.com include:zohomail.com -all": "v=spf1 a:mail.thebrilliantideas.com include:zohomail.com -all",
	}
	for in, want := range cases {
		if got := mergeSPF(in, host); got != want {
			t.Errorf("mergeSPF(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestProviderOf(t *testing.T) {
	if p := providerOf([]string{"mx.zoho.com", "mx2.zoho.com"}); p != "Zoho" {
		t.Errorf("got %q", p)
	}
	if p := providerOf(nil); p != "none" {
		t.Errorf("got %q", p)
	}
}
