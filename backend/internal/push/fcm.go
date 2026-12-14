package push

import (
	"bytes"
	"context"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// androidChannel is the notification channel the app creates for new mail.
const androidChannel = "mail"

// fcm sends to Firebase Cloud Messaging (HTTP v1) with a service account key.
type fcm struct {
	projectID string
	email     string
	keyID     string
	key       *rsa.PrivateKey
	tokenURL  string
	sendURL   string
	http      *http.Client

	mu      sync.Mutex
	access  string
	expires time.Time
}

func newFCM(file, apiURL string) (*fcm, error) {
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("FCM_CREDENTIALS_FILE: %w", err)
	}
	var sa struct {
		Type         string `json:"type"`
		ProjectID    string `json:"project_id"`
		PrivateKeyID string `json:"private_key_id"`
		PrivateKey   string `json:"private_key"`
		ClientEmail  string `json:"client_email"`
		TokenURI     string `json:"token_uri"`
	}
	if err := json.Unmarshal(raw, &sa); err != nil {
		return nil, fmt.Errorf("FCM_CREDENTIALS_FILE: %w", err)
	}
	if sa.Type != "service_account" || sa.ProjectID == "" || sa.ClientEmail == "" {
		return nil, errors.New("FCM_CREDENTIALS_FILE is not a Firebase service account key")
	}
	block, _ := pem.Decode([]byte(sa.PrivateKey))
	if block == nil {
		return nil, errors.New("FCM_CREDENTIALS_FILE: private_key is not PEM")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("FCM_CREDENTIALS_FILE: %w", err)
	}
	rk, ok := k.(*rsa.PrivateKey)
	if !ok {
		return nil, errors.New("FCM_CREDENTIALS_FILE: private_key is not RSA")
	}
	if sa.TokenURI == "" {
		sa.TokenURI = "https://oauth2.googleapis.com/token"
	}
	return &fcm{
		projectID: sa.ProjectID, email: sa.ClientEmail, keyID: sa.PrivateKeyID, key: rk,
		tokenURL: sa.TokenURI,
		sendURL:  apiURL + "/v1/projects/" + url.PathEscape(sa.ProjectID) + "/messages:send",
		http:     &http.Client{Timeout: 15 * time.Second},
	}, nil
}

// accessToken trades a signed JWT for an OAuth access token, kept until shortly before it expires.
func (f *fcm) accessToken(ctx context.Context) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.access != "" && time.Now().Before(f.expires) {
		return f.access, nil
	}
	now := time.Now()
	assertion, err := signJWT(map[string]string{"alg": "RS256", "typ": "JWT", "kid": f.keyID}, map[string]any{
		"iss":   f.email,
		"scope": "https://www.googleapis.com/auth/firebase.messaging",
		"aud":   f.tokenURL,
		"iat":   now.Unix(),
		"exp":   now.Add(time.Hour).Unix(),
	}, f.key)
	if err != nil {
		return "", err
	}
	form := url.Values{"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"}, "assertion": {assertion}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := f.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var t struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
		Error       string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&t)
	if resp.StatusCode != http.StatusOK || t.AccessToken == "" {
		return "", fmt.Errorf("fcm token: HTTP %d %s", resp.StatusCode, t.Error)
	}
	f.access = t.AccessToken
	f.expires = now.Add(time.Duration(max(t.ExpiresIn, 120))*time.Second - time.Minute)
	return f.access, nil
}

func (f *fcm) send(ctx context.Context, d Device, n Notification) (bool, error) {
	note := map[string]string{"body": n.Body}
	// Android has no subtitle: the address the mail arrived at joins the title.
	switch {
	case n.Title != "" && n.To != "":
		note["title"] = n.Title + " · " + n.To
	case n.Title != "":
		note["title"] = n.Title
	case n.To != "":
		note["title"] = n.To
	}
	androidNote := map[string]string{"channel_id": androidChannel, "sound": "default"}
	data := map[string]string{}
	if n.ThreadID != "" {
		data["threadId"], data["emailId"] = n.ThreadID, n.EmailID
		androidNote["tag"] = n.EmailID // one notification per message, replaced if sent twice
	}
	if n.Account != "" {
		data["account"] = n.Account
	}
	msg := map[string]any{"message": map[string]any{
		"token":        d.Token,
		"notification": note,
		"data":         data,
		"android": map[string]any{
			"priority":     "HIGH",
			"ttl":          "86400s",
			"notification": androidNote,
		},
	}}
	body, err := json.Marshal(msg)
	if err != nil {
		return false, err
	}
	access, err := f.accessToken(ctx)
	if err != nil {
		return false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, f.sendURL, bytes.NewReader(body))
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+access)
	req.Header.Set("Content-Type", "application/json")
	resp, err := f.http.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return false, nil
	}
	var e struct {
		Error struct {
			Status  string `json:"status"`
			Message string `json:"message"`
			Details []struct {
				ErrorCode string `json:"errorCode"`
			} `json:"details"`
		} `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&e)
	for _, det := range e.Error.Details {
		if det.ErrorCode == "UNREGISTERED" {
			return false, errGone
		}
	}
	switch {
	case resp.StatusCode == http.StatusNotFound:
		return false, errGone
	case resp.StatusCode == http.StatusBadRequest && strings.Contains(strings.ToLower(e.Error.Message), "registration token"):
		return false, errGone
	case resp.StatusCode == http.StatusUnauthorized:
		f.mu.Lock()
		f.access = ""
		f.mu.Unlock()
	}
	return false, fmt.Errorf("fcm: HTTP %d %s: %s", resp.StatusCode, e.Error.Status, e.Error.Message)
}
