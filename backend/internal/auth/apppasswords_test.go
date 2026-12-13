package auth

import (
	"strings"
	"testing"
)

func TestCleanAppPasswordName(t *testing.T) {
	for _, tc := range []struct {
		in, want string
		ok       bool
	}{
		{"  Outlook on my laptop ", "Outlook on my laptop", true},
		{"iPhone Mail ✉", "iPhone Mail ✉", true},
		{"", "", false},
		{"   ", "", false},
		{"tab\there", "", false},
		{"new\nline", "", false},
		{strings.Repeat("é", 64), strings.Repeat("é", 64), true},
		{strings.Repeat("é", 65), "", false},
	} {
		got, ok := cleanAppPasswordName(tc.in)
		if got != tc.want || ok != tc.ok {
			t.Errorf("cleanAppPasswordName(%q) = %q, %v; want %q, %v", tc.in, got, ok, tc.want, tc.ok)
		}
	}
}
