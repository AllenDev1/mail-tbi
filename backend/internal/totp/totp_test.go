package totp

import (
	"strings"
	"testing"
	"time"
)

// RFC 6238 Appendix B test vectors (SHA-1, 8 digits; we compare the last 6).
func TestRFC6238Vectors(t *testing.T) {
	secret := []byte("12345678901234567890")
	for unix, want8 := range map[int64]string{
		59:          "94287082",
		1111111109:  "07081804",
		1111111111:  "14050471",
		1234567890:  "89005924",
		2000000000:  "69279037",
		20000000000: "65353130",
	} {
		if got := Code(secret, Counter(time.Unix(unix, 0))); got != want8[2:] {
			t.Errorf("t=%d: got %s, want %s", unix, got, want8[2:])
		}
	}
}

func TestVerifyWindowAndReplay(t *testing.T) {
	secret := []byte("12345678901234567890")
	now := time.Unix(1234567890, 0)
	code := Code(secret, Counter(now))

	step, ok := Verify(secret, code[:3]+" "+code[3:], now, 0)
	if !ok || step != Counter(now) {
		t.Fatal("current code with a space must verify")
	}
	if _, ok := Verify(secret, code, now, step); ok {
		t.Fatal("a used code must not verify again (replay)")
	}
	if _, ok := Verify(secret, Code(secret, Counter(now)-1), now, 0); !ok {
		t.Fatal("previous step is accepted for clock drift")
	}
	if _, ok := Verify(secret, Code(secret, Counter(now)-3), now, 0); ok {
		t.Fatal("codes older than the window must fail")
	}
	if _, ok := Verify(secret, "12345", now, 0); ok {
		t.Fatal("wrong length must fail")
	}
}

func TestURI(t *testing.T) {
	u := URI([]byte("12345678901234567890"), "TBI Mail", "allen@thebrilliantideas.com")
	if !strings.HasPrefix(u, "otpauth://totp/TBI%20Mail:allen@thebrilliantideas.com?") || !strings.Contains(u, "secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ") {
		t.Fatal(u)
	}
}
