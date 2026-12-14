package admin

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

func TestStoreErrorKeepsMailServerDetailsOutOfTheAnswer(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		status int
		want   string
	}{
		{"duplicate", stalwart.SetError{Type: "alreadyExists", Description: "x:Account name 'jo' in table principals"},
			http.StatusConflict, "could not create the account: that address is already in use"},
		{"duplicate wrapped", fmt.Errorf("stalwart x:Account/set: %w", stalwart.SetError{Type: "invalidProperties", Description: "Email already in use"}),
			http.StatusConflict, "could not create the account: that address is already in use"},
		{"refused", stalwart.SetError{Type: "invalidProperties", Properties: []string{"quotas/maxDiskQuota"}},
			http.StatusBadRequest, "could not create the account: the mail server refused it; check the details and try again"},
		{"gone", stalwart.ErrNotFound,
			http.StatusNotFound, "could not create the account: it no longer exists; reload the page"},
		{"unreachable", errors.New("stalwart x:Account/set: HTTP 503: upstream connect error to http://stalwart:8080/jmap/"),
			http.StatusBadGateway, "could not create the account: the mail server did not answer; try again in a moment"},
	}
	for _, c := range cases {
		w := httptest.NewRecorder()
		storeError(w, httptest.NewRequest(http.MethodPost, "/api/admin/users", nil), "create the account", "that address is already in use", c.err)
		var body struct{ Error string }
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		if w.Code != c.status || body.Error != c.want {
			t.Errorf("%s: got %d %q, want %d %q", c.name, w.Code, body.Error, c.status, c.want)
		}
		if strings.Contains(body.Error, "stalwart") || strings.Contains(body.Error, "x:Account") {
			t.Errorf("%s: answer leaks mail server details: %q", c.name, body.Error)
		}
	}
}
