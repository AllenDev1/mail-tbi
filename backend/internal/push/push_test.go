package push

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReadEvents(t *testing.T) {
	stream := "event: ping\ndata: {}\n\n" +
		"event: state\ndata: {\"@type\":\"StateChange\",\n" +
		"data: \"changed\":{\"a\":{\"Email\":\"s2\"}}}\n\n" +
		": comment\n\n"
	var got []string
	lines := 0
	err := readEvents(strings.NewReader(stream), func() { lines++ }, func(d []byte) error {
		got = append(got, string(d))
		return nil
	})
	if !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("end of stream: got %v", err)
	}
	if len(got) != 2 || got[0] != "{}" || !strings.Contains(got[1], `"Email":"s2"`) {
		t.Fatalf("events: %q", got)
	}
	var sc map[string]any
	if json.Unmarshal([]byte(got[1]), &sc) != nil {
		t.Fatalf("multi-line data should join into valid JSON: %q", got[1])
	}
	if lines != 9 {
		t.Fatalf("alive called %d times, want 9", lines)
	}
}

func TestAnnounce(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	in := map[string]bool{"inbox": true}
	emails := []email{
		{ID: "new", MailboxIDs: in, ReceivedAt: now.Add(-time.Minute)},
		{ID: "read", MailboxIDs: in, Keywords: map[string]bool{"$seen": true}, ReceivedAt: now},
		{ID: "draft", MailboxIDs: in, Keywords: map[string]bool{"$draft": true}, ReceivedAt: now},
		{ID: "junk", MailboxIDs: map[string]bool{"junk": true}, ReceivedAt: now},
		{ID: "imported", MailboxIDs: in, ReceivedAt: now.Add(-48 * time.Hour)},
	}
	got := announce(emails, "inbox", now)
	if len(got) != 1 || got[0].ID != "new" {
		t.Fatalf("announce: %+v", got)
	}
}

func TestCompose(t *testing.T) {
	e := email{ID: "e1", ThreadID: "t1", Subject: "Quarterly\nnumbers"}
	e.From = append(e.From, struct {
		Name  string `json:"name"`
		Email string `json:"email"`
	}{Name: "", Email: "ana@example.com"})

	n := compose("none", []email{e})[0]
	if n.Title != "" || n.Body != "New message" || n.ThreadID != "t1" || n.EmailID != "e1" {
		t.Fatalf("none: %+v", n)
	}
	n = compose("sender", []email{e})[0]
	if n.Title != "ana@example.com" || n.Body != "New message" {
		t.Fatalf("sender: %+v", n)
	}
	n = compose("subject", []email{e})[0]
	if n.Title != "ana@example.com" || n.Body != "Quarterly numbers" {
		t.Fatalf("subject: %+v", n)
	}
	many := compose("subject", []email{e, e, e, e})
	if len(many) != 1 || many[0].Body != "You have 4 new messages" || many[0].ThreadID != "" {
		t.Fatalf("summary: %+v", many)
	}
	if got := clip(strings.Repeat("a", 100), 10); len([]rune(got)) != 10 {
		t.Fatalf("clip: %q", got)
	}
}

func TestSignJWTES256(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tok, err := signJWT(map[string]string{"alg": "ES256", "kid": "K"}, map[string]any{"iss": "T"}, key)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(tok, ".")
	sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
	if len(sig) != 64 {
		t.Fatalf("signature is %d bytes, want 64", len(sig))
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	r, s := new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])
	if !ecdsa.Verify(&key.PublicKey, sum[:], r, s) {
		t.Fatal("signature does not verify")
	}
}

func testAPNs(t *testing.T, prod, sandbox http.HandlerFunc) *apns {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	file := filepath.Join(t.TempDir(), "AuthKey.p8")
	_ = os.WriteFile(file, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600)
	a, err := newAPNs(file, "KEYID", "TEAMID", "com.example.app")
	if err != nil {
		t.Fatal(err)
	}
	p, s := httptest.NewServer(prod), httptest.NewServer(sandbox)
	t.Cleanup(p.Close)
	t.Cleanup(s.Close)
	a.prodURL, a.sandboxURL = p.URL, s.URL
	return a
}

func reason(w http.ResponseWriter, code int, r string) {
	w.WriteHeader(code)
	_, _ = w.Write([]byte(`{"reason":"` + r + `"}`))
}

func TestAPNsFallsBackToSandbox(t *testing.T) {
	var got map[string]any
	a := testAPNs(t,
		func(w http.ResponseWriter, r *http.Request) { reason(w, 400, "BadDeviceToken") },
		func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("apns-topic") != "com.example.app" || !strings.HasPrefix(r.Header.Get("Authorization"), "bearer ") {
				t.Errorf("headers: %v", r.Header)
			}
			if r.URL.Path != "/3/device/abc123" {
				t.Errorf("path %s", r.URL.Path)
			}
			_ = json.NewDecoder(r.Body).Decode(&got)
		})
	sandbox, err := a.send(context.Background(), Device{Token: "abc123", Platform: "ios"},
		Notification{Title: "Ana", Body: "Hi", ThreadID: "t1", EmailID: "e1", Account: "a1", To: "me@example.com"})
	if err != nil || !sandbox {
		t.Fatalf("send: sandbox=%v err=%v", sandbox, err)
	}
	aps := got["aps"].(map[string]any)
	alert := aps["alert"].(map[string]any)
	data := got["body"].(map[string]any)
	if aps["thread-id"] != "t1" || data["threadId"] != "t1" || data["account"] != "a1" || alert["title"] != "Ana" || alert["subtitle"] != "me@example.com" {
		t.Fatalf("payload: %v", got)
	}
}

func TestAddressed(t *testing.T) {
	n := Notification{Body: "New message", ThreadID: "t1"}
	one := Device{Account: "a1"}
	two := Device{Account: "a2", Multi: true}
	quiet := &Service{preview: "none"}
	if got := quiet.addressed(n, two, "me@example.com"); got.Account != "a2" || got.To != "" {
		t.Fatalf("preview none must not show the address: %+v", got)
	}
	shown := &Service{preview: "sender"}
	if got := shown.addressed(n, one, "me@example.com"); got.Account != "a1" || got.To != "" {
		t.Fatalf("one account needs no address: %+v", got)
	}
	if got := shown.addressed(n, two, "me@example.com"); got.To != "me@example.com" {
		t.Fatalf("several accounts with a sender preview: %+v", got)
	}
}

func TestAPNsGone(t *testing.T) {
	a := testAPNs(t,
		func(w http.ResponseWriter, r *http.Request) { reason(w, 410, "Unregistered") },
		func(w http.ResponseWriter, r *http.Request) { t.Error("sandbox should not be tried") })
	if _, err := a.send(context.Background(), Device{Token: "abc"}, Notification{Body: "x"}); !errors.Is(err, errGone) {
		t.Fatalf("want errGone, got %v", err)
	}
	b := testAPNs(t,
		func(w http.ResponseWriter, r *http.Request) { reason(w, 400, "BadDeviceToken") },
		func(w http.ResponseWriter, r *http.Request) { reason(w, 400, "BadDeviceToken") })
	if _, err := b.send(context.Background(), Device{Token: "abc"}, Notification{Body: "x"}); !errors.Is(err, errGone) {
		t.Fatalf("bad in both environments: want errGone, got %v", err)
	}
}

func TestFCM(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	var tokenCalls int
	var sent map[string]any
	unregistered := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			tokenCalls++
			_ = r.ParseForm()
			if r.Form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:jwt-bearer" || r.Form.Get("assertion") == "" {
				t.Errorf("token form: %v", r.Form)
			}
			_, _ = w.Write([]byte(`{"access_token":"AT","expires_in":3600}`))
		case "/v1/projects/p/messages:send":
			if r.Header.Get("Authorization") != "Bearer AT" {
				t.Errorf("auth: %s", r.Header.Get("Authorization"))
			}
			if unregistered {
				w.WriteHeader(404)
				_, _ = w.Write([]byte(`{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}`))
				return
			}
			_ = json.NewDecoder(r.Body).Decode(&sent)
			_, _ = w.Write([]byte(`{"name":"m"}`))
		}
	}))
	defer srv.Close()

	sa, _ := json.Marshal(map[string]string{
		"type": "service_account", "project_id": "p", "private_key_id": "k", "client_email": "x@p.iam",
		"token_uri":   srv.URL + "/token",
		"private_key": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
	})
	file := filepath.Join(t.TempDir(), "fcm.json")
	_ = os.WriteFile(file, sa, 0o600)
	f, err := newFCM(file, srv.URL)
	if err != nil {
		t.Fatal(err)
	}

	n := Notification{Body: "New message", ThreadID: "t1", EmailID: "e1"}
	for range 2 {
		if _, err := f.send(context.Background(), Device{Token: "tok", Platform: "android"}, n); err != nil {
			t.Fatal(err)
		}
	}
	if tokenCalls != 1 {
		t.Fatalf("access token fetched %d times, want 1 (cached)", tokenCalls)
	}
	m := sent["message"].(map[string]any)
	an := m["android"].(map[string]any)["notification"].(map[string]any)
	if m["token"] != "tok" || m["data"].(map[string]any)["threadId"] != "t1" || an["channel_id"] != "mail" {
		t.Fatalf("message: %v", sent)
	}

	if _, ok := m["notification"].(map[string]any)["title"]; ok {
		t.Fatal("an empty title should be left out")
	}

	// A phone with several accounts: the address joins the title, the account id rides in the data.
	addressed := Notification{Title: "Ana", Body: "Hi", ThreadID: "t1", EmailID: "e1", Account: "a1", To: "me@example.com"}
	if _, err := f.send(context.Background(), Device{Token: "tok", Platform: "android"}, addressed); err != nil {
		t.Fatal(err)
	}
	m = sent["message"].(map[string]any)
	if m["notification"].(map[string]any)["title"] != "Ana · me@example.com" || m["data"].(map[string]any)["account"] != "a1" {
		t.Fatalf("addressed message: %v", sent)
	}

	unregistered = true
	if _, err := f.send(context.Background(), Device{Token: "tok"}, n); !errors.Is(err, errGone) {
		t.Fatalf("want errGone, got %v", err)
	}
}
