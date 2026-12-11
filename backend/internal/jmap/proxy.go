// Package jmap exposes the signed-in user's mailbox to the web and mobile apps
// by proxying JMAP (RFC 8620/8621) to Stalwart under /api/jmap/.
//
// The apps never see a Stalwart credential: the proxy swaps the app session
// for a master-user Authorization header naming exactly the signed-in user,
// and Stalwart enforces that account's own permissions on every call.
package jmap

import (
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
			return nil
		},
	}
	return p, nil
}

func (p *Proxy) Routes(mux *http.ServeMux) {
	mux.Handle("GET /api/jmap/session", p.auth.Require(http.HandlerFunc(p.handleSession)))
	mux.Handle("/api/jmap/", p.auth.Require(p.rp))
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
