package stalwart

import (
	"maps"
	"testing"
)

func TestPasswordChangePatchRemovesAppPasswords(t *testing.T) {
	a := &Account{ID: "f", Credentials: map[string]Credential{
		"0": {Type: "Password"},
		"1": {Type: "AppPassword"},
		"2": {Type: "ApiKey"},
		"3": {Type: "AppPassword"},
	}}
	got := PasswordChangePatch(a, "new-password-123")
	want := map[string]any{
		"credentials/0/secret": "new-password-123",
		"credentials/1":        nil,
		"credentials/3":        nil,
	}
	if !maps.Equal(got, want) {
		t.Fatalf("patch = %v, want %v", got, want)
	}
}

func TestRemoveAppPasswordsPatchWithoutAny(t *testing.T) {
	a := &Account{Credentials: map[string]Credential{"0": {Type: "Password"}}}
	if p := RemoveAppPasswordsPatch(a); len(p) != 0 {
		t.Fatalf("patch = %v, want empty", p)
	}
}

func TestAppPasswordsCannotReadThePassword(t *testing.T) {
	// VerifyCredentials depends on this to refuse app passwords.
	for _, p := range []string{"sysAccountPasswordGet", "sysAccountPasswordUpdate", "sysAppPasswordCreate"} {
		found := false
		for _, d := range AppPasswordDisabled {
			found = found || d == p
		}
		if !found {
			t.Errorf("%s must be disabled for app passwords", p)
		}
	}
}
