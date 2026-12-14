package push

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sync"
	"time"
)

// apns sends to Apple's push service with token-based authentication: a JWT
// signed by the .p8 key from the Apple developer account.
type apns struct {
	key           *ecdsa.PrivateKey
	keyID, teamID string
	topic         string
	http          *http.Client
	prodURL       string
	sandboxURL    string

	mu    sync.Mutex
	jwt   string
	jwtAt time.Time
}

func newAPNs(keyFile, keyID, teamID, topic string) (*apns, error) {
	if keyID == "" || teamID == "" {
		return nil, errors.New("APNS_KEY_ID and APNS_TEAM_ID are required with APNS_KEY_FILE")
	}
	raw, err := os.ReadFile(keyFile)
	if err != nil {
		return nil, fmt.Errorf("APNS_KEY_FILE: %w", err)
	}
	key, err := parseAPNsKey(raw)
	if err != nil {
		return nil, fmt.Errorf("APNS_KEY_FILE: %w", err)
	}
	return &apns{
		key: key, keyID: keyID, teamID: teamID, topic: topic,
		http:       &http.Client{Timeout: 15 * time.Second}, // net/http speaks HTTP/2 to Apple
		prodURL:    "https://api.push.apple.com",
		sandboxURL: "https://api.sandbox.push.apple.com",
	}, nil
}

func parseAPNsKey(raw []byte) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, errors.New("not a PEM file (expected the AuthKey_XXXX.p8 from Apple)")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	ec, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("not an EC key")
	}
	return ec, nil
}

// token returns the provider JWT. Apple accepts one for an hour and refuses
// new ones more often than every 20 minutes, so it is renewed after 40.
func (a *apns) token() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.jwt != "" && time.Since(a.jwtAt) < 40*time.Minute {
		return a.jwt, nil
	}
	now := time.Now()
	t, err := signJWT(map[string]string{"alg": "ES256", "kid": a.keyID},
		map[string]any{"iss": a.teamID, "iat": now.Unix()}, a.key)
	if err != nil {
		return "", err
	}
	a.jwt, a.jwtAt = t, now
	return t, nil
}

func (a *apns) dropToken() {
	a.mu.Lock()
	a.jwt = ""
	a.mu.Unlock()
}

func (a *apns) send(ctx context.Context, d Device, n Notification) (bool, error) {
	err := a.post(ctx, d.Sandbox, d.Token, n)
	if !errors.Is(err, errWrongEnvironment) {
		return d.Sandbox, err
	}
	// Development builds get sandbox tokens, store builds production ones, and
	// an app does not know which it is. Try the other server once.
	if err := a.post(ctx, !d.Sandbox, d.Token, n); err != nil {
		if errors.Is(err, errWrongEnvironment) {
			return d.Sandbox, errGone
		}
		return d.Sandbox, err
	}
	return !d.Sandbox, nil
}

var errWrongEnvironment = errors.New("token belongs to the other APNs environment")

func (a *apns) post(ctx context.Context, sandbox bool, token string, n Notification) error {
	alert := map[string]string{"body": n.Body}
	if n.Title != "" {
		alert["title"] = n.Title
	}
	if n.To != "" {
		alert["subtitle"] = n.To
	}
	aps := map[string]any{"alert": alert, "sound": "default"}
	if n.ThreadID != "" {
		aps["thread-id"] = n.ThreadID
	}
	payload := map[string]any{"aps": aps}
	// expo-notifications hands the app the "body" object of a remote
	// notification as its data.
	data := map[string]string{}
	if n.ThreadID != "" {
		data["threadId"], data["emailId"] = n.ThreadID, n.EmailID
	}
	if n.Account != "" {
		data["account"] = n.Account
	}
	if len(data) > 0 {
		payload["body"] = data
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	jwt, err := a.token()
	if err != nil {
		return err
	}
	base := a.prodURL
	if sandbox {
		base = a.sandboxURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/3/device/"+token, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "bearer "+jwt)
	req.Header.Set("apns-topic", a.topic)
	req.Header.Set("apns-push-type", "alert")
	req.Header.Set("apns-priority", "10")
	req.Header.Set("apns-expiration", fmt.Sprint(time.Now().Add(24*time.Hour).Unix()))
	if n.EmailID != "" && len(n.EmailID) <= 64 {
		req.Header.Set("apns-collapse-id", n.EmailID)
	}
	resp, err := a.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return nil
	}
	var e struct {
		Reason string `json:"reason"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&e)
	switch {
	case resp.StatusCode == http.StatusGone || e.Reason == "Unregistered" || e.Reason == "DeviceTokenNotForTopic":
		return errGone
	case e.Reason == "BadDeviceToken":
		return errWrongEnvironment
	case e.Reason == "ExpiredProviderToken" || e.Reason == "InvalidProviderToken":
		a.dropToken()
	}
	return fmt.Errorf("apns: HTTP %d %s", resp.StatusCode, e.Reason)
}

// signJWT returns a compact JWT signed with ES256 (P-256) or RS256 (RSA).
func signJWT(header map[string]string, claims map[string]any, key crypto.Signer) (string, error) {
	h, err := json.Marshal(header)
	if err != nil {
		return "", err
	}
	c, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding
	unsigned := enc.EncodeToString(h) + "." + enc.EncodeToString(c)
	sum := sha256.Sum256([]byte(unsigned))
	var sig []byte
	switch k := key.(type) {
	case *ecdsa.PrivateKey:
		r, s, err := ecdsa.Sign(rand.Reader, k, sum[:])
		if err != nil {
			return "", err
		}
		// JWS wants the raw r||s, each padded to the curve size, not DER.
		size := (k.Curve.Params().BitSize + 7) / 8
		sig = make([]byte, 2*size)
		r.FillBytes(sig[:size])
		s.FillBytes(sig[size:])
	default:
		sig, err = key.Sign(rand.Reader, sum[:], crypto.SHA256) // RSA PKCS#1 v1.5
		if err != nil {
			return "", err
		}
	}
	return unsigned + "." + enc.EncodeToString(sig), nil
}
