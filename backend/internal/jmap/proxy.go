// Package jmap exposes the signed-in user's mailbox to the web and mobile apps
// by proxying JMAP (RFC 8620/8621) to Stalwart under /api/jmap/.
//
// The apps never see a Stalwart credential: the proxy swaps the app session
// for a master-user Authorization header naming exactly the signed-in user,
// and Stalwart enforces that account's own permissions on every call.
package jmap

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strings"

	"github.com/AllenDev1/mail-tbi/backend/internal/auth"
	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

type Proxy struct {
	st   *stalwart.Client
	auth *auth.Service
	rp   *httputil.ReverseProxy
}

func New(st *stalwart.Client, a *auth.Service) (*Proxy, error) {
	target, err := url.Parse(st.Base())
	if err != nil {
		return nil, err
	}
	p := &Proxy{st: st, auth: a}
	p.rp = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			sess := auth.FromContext(pr.In.Context())
			pr.SetURL(target)
			pr.Out.URL.Path = "/jmap/" + strings.TrimPrefix(pr.In.URL.Path, "/api/jmap/")
			pr.Out.URL.RawPath = ""
			pr.Out.Host = target.Host
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("X-TBI-Request")
			pr.Out.Header.Set("Authorization", st.ImpersonationAuth(sess.Login))
		},
		FlushInterval: -1, // stream EventSource push immediately
		ModifyResponse: func(r *http.Response) error {
			r.Header.Del("Set-Cookie")
			r.Header.Del("WWW-Authenticate") // no browser basic-auth prompt
			if strings.HasPrefix(r.Request.URL.Path, "/jmap/download/") {
				// Attachments come from strangers: never render them as pages of
				// this origin, even when opened in a new tab.
				cd := r.Header.Get("Content-Disposition")
				if !strings.HasPrefix(strings.ToLower(cd), "attachment") {
					if i := strings.Index(cd, ";"); i >= 0 {
						cd = "attachment" + cd[i:]
					} else {
						cd = "attachment"
					}
					r.Header.Set("Content-Disposition", cd)
				}
				r.Header.Set("Content-Security-Policy", "sandbox; default-src 'none'")
				r.Header.Set("X-Content-Type-Options", "nosniff")
			}
			return nil
		},
	}
	return p, nil
}

func (p *Proxy) Routes(mux *http.ServeMux) {
	mux.Handle("GET /api/jmap/session", p.auth.Require(http.HandlerFunc(p.handleSession)))
	mux.Handle("/api/jmap/", p.auth.Require(guard(p.rp)))
}

// Only standard mail JMAP reaches Stalwart. Its management extension
// (urn:stalwart:jmap, "x:" methods) is never proxied: admin work goes through
// the audited admin API, and an admin's mail session must not carry it.
var allowedCapabilities = map[string]bool{
	"urn:ietf:params:jmap:core":             true,
	"urn:ietf:params:jmap:mail":             true,
	"urn:ietf:params:jmap:submission":       true,
	"urn:ietf:params:jmap:vacationresponse": true,
}

const maxRequestBytes = 10 << 20

func guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") != "" {
			httpx.Error(w, http.StatusBadRequest, "upgrade not supported")
			return
		}
		rest := strings.TrimPrefix(r.URL.Path, "/api/jmap/")
		switch {
		case rest == "" && r.Method == http.MethodPost:
			body, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBytes+1))
			if err != nil || len(body) > maxRequestBytes {
				httpx.Error(w, http.StatusRequestEntityTooLarge, "request too large")
				return
			}
			if msg := checkRequest(body); msg != "" {
				httpx.Error(w, http.StatusForbidden, msg)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			r.ContentLength = int64(len(body))
		case strings.HasPrefix(rest, "upload/") && r.Method == http.MethodPost:
		case strings.HasPrefix(rest, "download/") && r.Method == http.MethodGet:
		case strings.HasPrefix(rest, "eventsource") && r.Method == http.MethodGet:
		default:
			httpx.Error(w, http.StatusNotFound, "not found")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// checkRequest returns why a JMAP API request is refused, or "".
func checkRequest(body []byte) string {
	var req struct {
		Using       []string            `json:"using"`
		MethodCalls [][]json.RawMessage `json:"methodCalls"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		return "malformed JMAP request"
	}
	for _, c := range req.Using {
		if !allowedCapabilities[c] {
			return "capability not available: " + c
		}
	}
	for _, call := range req.MethodCalls {
		var name string
		if len(call) == 0 || json.Unmarshal(call[0], &name) != nil || strings.Contains(name, ":") || !strings.Contains(name, "/") {
			return "method not available"
		}
	}
	return ""
}

var stalwartJMAP = regexp.MustCompile(`^https?://[^/]+/jmap`)

// handleSession returns Stalwart's JMAP session object with every endpoint
// URL pointed back through this proxy. URLs are root-relative ("/api/jmap/...")
// so they work behind any host name; clients resolve them against their base URL.
func (p *Proxy) handleSession(w http.ResponseWriter, r *http.Request) {
	sess := auth.FromContext(r.Context())
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, p.st.Base()+"/jmap/session", nil)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	req.Header.Set("Authorization", p.st.ImpersonationAuth(sess.Login))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		httpx.Error(w, http.StatusBadGateway, "mail server unavailable")
		return
	}
	var s map[string]any
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&s); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for _, k := range []string{"apiUrl", "downloadUrl", "uploadUrl", "eventSourceUrl"} {
		if v, ok := s[k].(string); ok {
			s[k] = stalwartJMAP.ReplaceAllLiteralString(v, "/api/jmap")
		}
	}
	httpx.JSON(w, http.StatusOK, s)
}
