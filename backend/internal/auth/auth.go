// Package auth handles sign-in, sessions and the request middleware.
//
// Users sign in with their own mailbox password, which is checked by Stalwart
// and then discarded. The API issues its own opaque session token (cookie for
// the web app, bearer token for mobile) and reaches the user's mailbox through
// Stalwart impersonation, so no user password is ever stored.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/AllenDev1/mail-tbi/backend/internal/config"
	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

const (
	cookieName      = "tbi_session"
	csrfHeader      = "X-TBI-Request"
	revalidateEvery = 5 * time.Minute
	directoryTTL    = time.Minute
)

type Session struct {
	Login       string // the account's primary address
	DisplayName string
	IsAdmin     bool
	Client      string
	MFA         bool // signed in (or confirmed) with a second factor
	tokenHash   []byte
}

// TokenHash identifies the session in the database (the SHA-256 of its token).
func (s *Session) TokenHash() []byte { return s.tokenHash }

type ctxKey struct{}

func FromContext(ctx context.Context) *Session {
	s, _ := ctx.Value(ctxKey{}).(*Session)
	return s
}

type Service struct {
	db      *pgxpool.Pool
	st      *stalwart.Client
	cfg     *config.Config
	byIP    *limiter // failed sign-ins per client IP
	byLogin *limiter // failed sign-ins per account and IP; also security actions
	byAcct  *limiter // failed sign-ins per account from anywhere (high ceiling)

	dirMu   sync.Mutex
	dir     *stalwart.Directory
	dirTime time.Time
}

func NewService(db *pgxpool.Pool, st *stalwart.Client, cfg *config.Config) *Service {
	return &Service{
		db:      db,
		st:      st,
		cfg:     cfg,
		byIP:    newLimiter(30, 15*time.Minute),
		byLogin: newLimiter(8, 15*time.Minute),
		byAcct:  newLimiter(60, 15*time.Minute),
	}
}

func (s *Service) Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.Handle("POST /api/auth/logout", s.Require(http.HandlerFunc(s.handleLogout)))
	mux.Handle("POST /api/auth/logout-all", s.Require(http.HandlerFunc(s.handleLogoutAll)))
	mux.Handle("GET /api/auth/me", s.Require(http.HandlerFunc(s.handleMe)))
	s.accountRoutes(mux)
}

// Directory returns domains and accounts, cached for a minute.
func (s *Service) Directory(ctx context.Context) (*stalwart.Directory, error) {
	s.dirMu.Lock()
	defer s.dirMu.Unlock()
	if s.dir != nil && time.Since(s.dirTime) < directoryTTL {
		return s.dir, nil
	}
	d, err := s.st.Directory(ctx)
	if err != nil {
		if s.dir != nil {
			slog.Warn("directory refresh failed; serving cached copy", "err", err)
			return s.dir, nil
		}
		return nil, err
	}
	s.dir, s.dirTime = d, time.Now()
	return d, nil
}

// InvalidateDirectory forces the next Directory call to reload (after admin changes).
func (s *Service) InvalidateDirectory() {
	s.dirMu.Lock()
	s.dirTime = time.Time{}
	s.dirMu.Unlock()
}

// Domains returns the hosted domain names.
func (s *Service) Domains(ctx context.Context) []string {
	d, err := s.Directory(ctx)
	if err != nil {
		slog.Warn("list domains", "err", err)
		return []string{}
	}
	out := make([]string, 0, len(d.Domains))
	for _, x := range d.Domains {
		out = append(out, strings.ToLower(x.Name))
	}
	return out
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	Client   string `json:"client"` // "web" (default) or "mobile"
}

func (s *Service) handleLogin(w http.ResponseWriter, r *http.Request) {
	var in loginRequest
	if !httpx.Decode(w, r, &in) {
		return
	}
	login := strings.ToLower(strings.TrimSpace(in.Email))
	if login == "" || in.Password == "" || len(login) > 254 || len(in.Password) > 1024 {
		httpx.Error(w, http.StatusBadRequest, "email and password are required")
		return
	}
	ip := httpx.ClientIP(r)
	// "%" is Stalwart's impersonation separator: never let a user supply it.
	if strings.Contains(login, "%") {
		httpx.Error(w, http.StatusUnauthorized, "invalid email or password")
		return
	}
	// Only failures count, keyed on account+IP: someone guessing elsewhere
	// cannot lock a person out of their own sign-in. The per-account ceiling
	// still stops slow guessing spread across many IPs.
	if s.byIP.blocked(ip) || s.byLogin.blocked(login+"|"+ip) || s.byAcct.blocked(login) {
		httpx.Error(w, http.StatusTooManyRequests, "too many attempts, try again in 15 minutes")
		return
	}

	js, err := s.st.VerifyCredentials(r.Context(), login, in.Password)
	if errors.Is(err, stalwart.ErrBadCredentials) {
		s.byIP.allow(ip)
		s.byLogin.allow(login + "|" + ip)
		s.byAcct.allow(login)
		slog.Warn("login failed", "login", login, "ip", ip)
		httpx.Error(w, http.StatusUnauthorized, "invalid email or password")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.byLogin.clear(login + "|" + ip)
	if strings.EqualFold(js.Username, s.cfg.ServiceUser) {
		httpx.Error(w, http.StatusForbidden, "the service account cannot sign in to webmail")
		return
	}

	sess := &Session{Login: strings.ToLower(js.Username), Client: "web"}
	if sess.Login == "" {
		sess.Login = login
	}
	if in.Client == "mobile" {
		sess.Client = "mobile"
	}

	// Two-step sign-in: the password was right; now ask for the code.
	if on, err := s.twoFactorEnabled(r.Context(), sess.Login); err != nil {
		httpx.Internal(w, r, err)
		return
	} else if on {
		challenge, err := s.newChallenge(r.Context(), sess.Login, sess.Client)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]any{"twoFactorRequired": true, "challenge": challenge})
		return
	}
	s.issue(w, r, sess, ip)
}

// issue creates the session and answers the sign-in request.
func (s *Service) issue(w http.ResponseWriter, r *http.Request, sess *Session, ip string) {
	if d, err := s.Directory(r.Context()); err == nil {
		if a := d.FindByAddress(sess.Login); a != nil {
			sess.DisplayName = a.DisplayName()
			sess.IsAdmin = a.IsAdmin()
		}
	}

	token, err := s.create(r.Context(), sess, r.UserAgent(), ip)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	slog.Info("login", "login", sess.Login, "client", sess.Client, "mfa", sess.MFA, "ip", ip)

	resp := map[string]any{"user": s.me(r.Context(), sess)}
	if sess.Client == "mobile" {
		resp["token"] = token
	} else {
		http.SetCookie(w, &http.Cookie{
			Name: cookieName, Value: token, Path: "/api/",
			HttpOnly: true, Secure: s.cfg.SecureCookies, SameSite: http.SameSiteStrictMode,
			MaxAge: int(s.cfg.SessionTTL.Seconds()),
		})
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func (s *Service) handleLogout(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	_, _ = s.db.Exec(r.Context(), `DELETE FROM sessions WHERE token_hash=$1`, sess.tokenHash)
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: "", Path: "/api/", MaxAge: -1,
		HttpOnly: true, Secure: s.cfg.SecureCookies, SameSite: http.SameSiteStrictMode})
	w.WriteHeader(http.StatusNoContent)
}

// handleLogoutAll ends every session of the account, on every device.
func (s *Service) handleLogoutAll(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	if err := s.RevokeAll(r.Context(), sess.Login); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	slog.Info("logout everywhere", "login", sess.Login, "ip", httpx.ClientIP(r))
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: "", Path: "/api/", MaxAge: -1,
		HttpOnly: true, Secure: s.cfg.SecureCookies, SameSite: http.SameSiteStrictMode})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) handleMe(w http.ResponseWriter, r *http.Request) {
	httpx.JSON(w, http.StatusOK, s.me(r.Context(), FromContext(r.Context())))
}

func (s *Service) me(ctx context.Context, sess *Session) map[string]any {
	addresses := []string{sess.Login}
	if d, err := s.Directory(ctx); err == nil {
		if a := d.FindByAddress(sess.Login); a != nil {
			addresses = d.Addresses(a)
		}
	}
	twoFactor, _ := s.twoFactorEnabled(ctx, sess.Login)
	return map[string]any{
		"login":       sess.Login,
		"displayName": sess.DisplayName,
		"isAdmin":     sess.IsAdmin,
		"twoFactor":   twoFactor,
		// The admin console needs two-step sign-in; the app guides the admin there.
		"twoFactorRequired": s.adminNeedsMFA(sess),
		"addresses":         addresses,
		// Hosted domains: the web app flags mail from anywhere else as external.
		"domains": s.Domains(ctx),
	}
}

// ------------------------------------------------------------------ sessions

func hashToken(t string) []byte {
	h := sha256.Sum256([]byte(t))
	return h[:]
}

func (s *Service) create(ctx context.Context, sess *Session, ua, ip string) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(b)
	if len(ua) > 300 {
		ua = ua[:300]
	}
	_, err := s.db.Exec(ctx, `INSERT INTO sessions
		(token_hash, login, display_name, is_admin, client, user_agent, ip, expires_at, mfa)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
		hashToken(token), sess.Login, sess.DisplayName, sess.IsAdmin, sess.Client, ua, ip,
		time.Now().Add(s.cfg.SessionTTL), sess.MFA)
	return token, err
}

// RevokeAll ends every session of an account. Call it whenever an account is
// deleted or has its password or role changed: impersonated sessions do not
// notice such changes on their own.
func (s *Service) RevokeAll(ctx context.Context, login string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM sessions WHERE lower(login)=lower($1)`, login)
	return err
}

// RevokeOthers ends every session of the request's account except its own
// (after the user changes their password, for example).
func (s *Service) RevokeOthers(r *http.Request) error {
	sess := FromContext(r.Context())
	if sess == nil {
		return errors.New("no session")
	}
	_, err := s.db.Exec(r.Context(), `DELETE FROM sessions WHERE lower(login)=lower($1) AND token_hash<>$2`,
		sess.Login, sess.tokenHash)
	return err
}

// Require authenticates the request and puts the *Session in its context.
func (s *Service) Require(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, viaCookie := "", false
		if h := r.Header.Get("Authorization"); strings.HasPrefix(h, "Bearer ") {
			token = strings.TrimPrefix(h, "Bearer ")
		} else if c, err := r.Cookie(cookieName); err == nil {
			token, viaCookie = c.Value, true
		}
		if token == "" {
			httpx.Error(w, http.StatusUnauthorized, "not signed in")
			return
		}
		// Cookie-authenticated writes must carry a custom header, which a
		// cross-site form or image cannot send (defence in depth with SameSite).
		if viaCookie && r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get(csrfHeader) == "" {
			httpx.Error(w, http.StatusForbidden, "missing "+csrfHeader+" header")
			return
		}

		sess := &Session{tokenHash: hashToken(token)}
		var lastSeen, expires time.Time
		err := s.db.QueryRow(r.Context(), `SELECT login, display_name, is_admin, client, mfa, last_seen_at, expires_at
			FROM sessions WHERE token_hash=$1`, sess.tokenHash).
			Scan(&sess.Login, &sess.DisplayName, &sess.IsAdmin, &sess.Client, &sess.MFA, &lastSeen, &expires)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && time.Now().After(expires)) {
			httpx.Error(w, http.StatusUnauthorized, "session expired")
			return
		}
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		// A session left unused (a lost phone, a shared computer) ends on its own.
		if s.cfg.SessionIdle > 0 && time.Since(lastSeen) > s.cfg.SessionIdle {
			_, _ = s.db.Exec(r.Context(), `DELETE FROM sessions WHERE token_hash=$1`, sess.tokenHash)
			httpx.Error(w, http.StatusUnauthorized, "session expired")
			return
		}

		// Every few minutes, confirm the account still exists and refresh its role.
		if time.Since(lastSeen) > revalidateEvery {
			if d, err := s.Directory(r.Context()); err == nil {
				a := d.FindByAddress(sess.Login)
				if a == nil {
					_ = s.RevokeAll(r.Context(), sess.Login)
					httpx.Error(w, http.StatusUnauthorized, "account no longer active")
					return
				}
				sess.IsAdmin, sess.DisplayName = a.IsAdmin(), a.DisplayName()
			}
			_, _ = s.db.Exec(r.Context(), `UPDATE sessions SET last_seen_at=now(), is_admin=$2, display_name=$3
				WHERE token_hash=$1`, sess.tokenHash, sess.IsAdmin, sess.DisplayName)
		}

		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, sess)))
	})
}

// adminNeedsMFA reports whether an admin must turn on two-step sign-in (or
// sign in again with it) before using the admin console.
func (s *Service) adminNeedsMFA(sess *Session) bool {
	return sess.IsAdmin && s.cfg.AdminRequire2FA && !sess.MFA
}

// RequireAdmin is Require plus an admin-role check and, when configured,
// a session confirmed with two-step sign-in.
func (s *Service) RequireAdmin(next http.Handler) http.Handler {
	return s.Require(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sess := FromContext(r.Context())
		if !sess.IsAdmin {
			httpx.Error(w, http.StatusForbidden, "administrators only")
			return
		}
		if s.adminNeedsMFA(sess) {
			httpx.Error(w, http.StatusForbidden, "the admin console needs two-step sign-in: turn it on under Account security, or sign in again with your code")
			return
		}
		next.ServeHTTP(w, r)
	}))
}

// CleanupExpired deletes expired sessions; run by the job queue.
func (s *Service) CleanupExpired(ctx context.Context) error {
	if _, err := s.db.Exec(ctx, `DELETE FROM login_challenges WHERE expires_at < now()`); err != nil {
		return err
	}
	_, err := s.db.Exec(ctx, `DELETE FROM sessions WHERE expires_at < now()`)
	return err
}
