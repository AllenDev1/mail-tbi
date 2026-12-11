package cloudflare

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestZonesPaginatesAndAuthenticates(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}`))
			return
		}
		page := r.URL.Query().Get("page")
		name := map[string]string{"1": "a.com", "2": "b.com"}[page]
		_, _ = w.Write([]byte(`{"success":true,"errors":[],"result":[{"id":"z` + page + `","name":"` + name + `","status":"active"}],"result_info":{"page":` + page + `,"total_pages":2}}`))
	}))
	defer srv.Close()

	zones, err := New(srv.URL, "tok").Zones(context.Background())
	if err != nil || len(zones) != 2 || zones[1].Name != "b.com" {
		t.Fatalf("zones=%+v err=%v", zones, err)
	}
	_, err = New(srv.URL, "wrong").Zones(context.Background())
	if err == nil || !strings.Contains(err.Error(), "Authentication error") {
		t.Fatalf("Cloudflare's message must reach the admin, got %v", err)
	}
}

func TestCreateRecordSendsDefaults(t *testing.T) {
	var got Record
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/zones/z1/dns_records" {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		got.ID = "new"
		b, _ := json.Marshal(map[string]any{"success": true, "result": got})
		_, _ = w.Write(b)
	}))
	defer srv.Close()

	ten := 10
	rec, err := New(srv.URL, "tok").CreateRecord(context.Background(), "z1", Record{Type: "MX", Name: "a.com", Content: "mail.a.com", Priority: &ten})
	if err != nil || rec.ID != "new" {
		t.Fatalf("rec=%+v err=%v", rec, err)
	}
	if got.TTL != 1 || got.Comment != Comment || got.Priority == nil || *got.Priority != 10 {
		t.Fatalf("automatic TTL, comment and priority expected: %+v", got)
	}
}

func TestZoneFor(t *testing.T) {
	zones := []Zone{{ID: "1", Name: "thebrilliantideas.com"}, {ID: "2", Name: "nepaler.com"}, {ID: "3", Name: "mail.nepaler.com"}}
	for name, want := range map[string]string{
		"nepaler.com":                "2",
		"mail.thebrilliantideas.com": "1",
		"x.mail.nepaler.com":         "3",
		"Nepaler.com.":               "2",
	} {
		if z := ZoneFor(zones, name); z == nil || z.ID != want {
			t.Errorf("ZoneFor(%s) = %+v, want %s", name, z, want)
		}
	}
	if ZoneFor(zones, "notnepaler.com") != nil {
		t.Error("a suffix that is not a parent domain must not match")
	}
}
