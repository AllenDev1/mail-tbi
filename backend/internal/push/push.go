// Package push sends push notifications of new mail to the mobile app.
//
// The phone registers its native device token (APNs on iOS, FCM on Android)
// with its app session. For every account with a registered phone, the API
// keeps a JMAP push stream (EventSource) open to Stalwart as that account. When
// new mail lands in the inbox, it sends a notification straight to Apple or
// Google: no other push service sits in between.
//
// What a notification shows is set by PUSH_PREVIEW. By default it says only
// "New message", so no sender or subject passes through Apple or Google.
package push

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/AllenDev1/mail-tbi/backend/internal/auth"
	"github.com/AllenDev1/mail-tbi/backend/internal/config"
	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

// Notification is one alert for one phone.
type Notification struct {
	Title    string // empty: the platform shows the app name
	Body     string
	ThreadID string // the conversation the app opens when tapped; empty for a summary
	EmailID  string
	// Account is the app's own opaque name for the account the mail arrived
	// in, so a tap opens that account on a phone signed in to several.
	Account string
	// To is the address the mail arrived at, shown on a phone signed in to
	// several accounts when the preview already shows the sender.
	To string
}

// Device is a registered phone.
type Device struct {
	Token    string
	Platform string // "ios" | "android"
	Sandbox  bool   // iOS development build: Apple's sandbox server
	Account  string // the app's name for the account (see Notification.Account)
	Multi    bool   // the phone is signed in to more than one account
}

// errGone means the token no longer reaches the app (uninstalled, or the
// token was replaced): the device is forgotten.
var errGone = errors.New("device token is no longer valid")

type sender interface {
	// send delivers n. For iOS it returns the environment that worked, which
	// can differ from d.Sandbox the first time a development build is used.
	send(ctx context.Context, d Device, n Notification) (sandbox bool, err error)
}

type Service struct {
	db      *pgxpool.Pool
	st      *stalwart.Client
	auth    *auth.Service
	idle    time.Duration
	preview string
	senders map[string]sender // by platform; a platform is off when missing
	wake    chan struct{}
}

func New(db *pgxpool.Pool, st *stalwart.Client, a *auth.Service, cfg *config.Config) *Service {
	s := &Service{
		db: db, st: st, auth: a, idle: cfg.SessionIdle, preview: cfg.Push.Preview,
		senders: map[string]sender{},
		wake:    make(chan struct{}, 1),
	}
	p := cfg.Push
	// Compose always names the key files; a file that is not there means that
	// platform is simply not set up.
	present := func(f string) bool {
		_, err := os.Stat(f)
		return f != "" && !errors.Is(err, fs.ErrNotExist)
	}
	if present(p.APNsKeyFile) {
		if a, err := newAPNs(p.APNsKeyFile, p.APNsKeyID, p.APNsTeamID, p.APNsTopic); err != nil {
			slog.Error("push: iOS notifications are off", "err", err)
		} else {
			s.senders["ios"] = a
		}
	}
	if present(p.FCMCredentialsFile) {
		if f, err := newFCM(p.FCMCredentialsFile, p.FCMAPIURL); err != nil {
			slog.Error("push: Android notifications are off", "err", err)
		} else {
			s.senders["android"] = f
		}
	}
	slog.Info("push notifications", "ios", s.senders["ios"] != nil, "android", s.senders["android"] != nil, "preview", s.preview)
	return s
}

func (s *Service) Routes(mux *http.ServeMux) {
	mux.Handle("GET /api/push/device", s.auth.Require(http.HandlerFunc(s.handleStatus)))
	mux.Handle("PUT /api/push/device", s.auth.Require(http.HandlerFunc(s.handleRegister)))
	mux.Handle("DELETE /api/push/device", s.auth.Require(http.HandlerFunc(s.handleUnregister)))
}

// Device tokens are hex (APNs) or URL-safe base64 with a colon (FCM).
var tokenRe = regexp.MustCompile(`^[A-Za-z0-9_:\-.]+$`)

// The app's name for an account: short, opaque, safe to pass through Apple and Google.
var accountRe = regexp.MustCompile(`^[A-Za-z0-9_\-]{0,64}$`)

func (s *Service) handleStatus(w http.ResponseWriter, r *http.Request) {
	sess := auth.FromContext(r.Context())
	var registered bool
	err := s.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM push_devices WHERE session_hash=$1)`,
		sess.TokenHash()).Scan(&registered)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"ios":        s.senders["ios"] != nil,
		"android":    s.senders["android"] != nil,
		"registered": registered,
		"preview":    s.preview,
	})
}

// handleRegister links this phone to the session. A session has one phone, so
// a new token (tokens change now and then) replaces the old one. A phone signed
// in to several accounts registers once with each account's session.
func (s *Service) handleRegister(w http.ResponseWriter, r *http.Request) {
	sess := auth.FromContext(r.Context())
	if sess.Client != "mobile" {
		httpx.Error(w, http.StatusForbidden, "push notifications are for the mobile app")
		return
	}
	var in struct {
		Token    string `json:"token"`
		Platform string `json:"platform"`
		Account  string `json:"account"` // optional: the app's name for this account
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	if in.Platform != "ios" && in.Platform != "android" {
		httpx.Error(w, http.StatusBadRequest, "platform must be ios or android")
		return
	}
	if len(in.Token) < 16 || len(in.Token) > 4096 || !tokenRe.MatchString(in.Token) {
		httpx.Error(w, http.StatusBadRequest, "invalid device token")
		return
	}
	if !accountRe.MatchString(in.Account) {
		httpx.Error(w, http.StatusBadRequest, "invalid account name")
		return
	}
	if s.senders[in.Platform] == nil {
		httpx.JSON(w, http.StatusOK, map[string]any{"enabled": false})
		return
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	if _, err := tx.Exec(r.Context(), `DELETE FROM push_devices WHERE session_hash=$1 AND token<>$2`,
		sess.TokenHash(), in.Token); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// The same token under another session of this account is the same phone
	// signed in again; under another account's session it is a second account.
	if _, err := tx.Exec(r.Context(), `DELETE FROM push_devices WHERE token=$1 AND lower(login)=lower($2) AND session_hash<>$3`,
		in.Token, sess.Login, sess.TokenHash()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if _, err := tx.Exec(r.Context(), `INSERT INTO push_devices (token, platform, login, session_hash, account)
		VALUES ($1,$2,$3,$4,$5)
		ON CONFLICT (token, session_hash) DO UPDATE SET platform=EXCLUDED.platform, login=EXCLUDED.login,
			account=EXCLUDED.account, updated_at=now()`,
		in.Token, in.Platform, sess.Login, sess.TokenHash(), in.Account); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.poke()
	httpx.JSON(w, http.StatusOK, map[string]any{"enabled": true})
}

func (s *Service) handleUnregister(w http.ResponseWriter, r *http.Request) {
	sess := auth.FromContext(r.Context())
	if _, err := s.db.Exec(r.Context(), `DELETE FROM push_devices WHERE session_hash=$1`, sess.TokenHash()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.poke()
	w.WriteHeader(http.StatusNoContent)
}

// poke asks Run to look at the registered devices now.
func (s *Service) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// liveDevices is the condition for a device whose session can still be used.
// A session left idle ends at its next use, so its phone gets nothing meanwhile.
const liveDevices = `FROM push_devices d JOIN sessions s ON s.token_hash = d.session_hash
	WHERE s.expires_at > now() AND s.last_seen_at > now() - make_interval(secs => $1)`

func (s *Service) idleSeconds() float64 {
	if s.idle <= 0 {
		return (100 * 365 * 24 * time.Hour).Seconds()
	}
	return s.idle.Seconds()
}

func (s *Service) watchedLogins(ctx context.Context) (map[string]bool, error) {
	rows, err := s.db.Query(ctx, `SELECT DISTINCT lower(d.login) `+liveDevices, s.idleSeconds())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var l string
		if err := rows.Scan(&l); err != nil {
			return nil, err
		}
		out[l] = true
	}
	return out, rows.Err()
}

func (s *Service) devices(ctx context.Context, login string) ([]Device, error) {
	// One row per phone, with whether that phone also holds other accounts.
	rows, err := s.db.Query(ctx, `SELECT DISTINCT ON (d.token) d.token, d.platform, d.sandbox, d.account,
			EXISTS(SELECT 1 FROM push_devices o WHERE o.token = d.token AND lower(o.login) <> lower(d.login))
		`+liveDevices+` AND lower(d.login)=lower($2)
		ORDER BY d.token, d.updated_at DESC`,
		s.idleSeconds(), login)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Device
	for rows.Next() {
		var d Device
		if err := rows.Scan(&d.Token, &d.Platform, &d.Sandbox, &d.Account, &d.Multi); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// deliver sends the notifications to every phone of the account.
func (s *Service) deliver(ctx context.Context, login string, ns []Notification) {
	devs, err := s.devices(ctx, login)
	if err != nil {
		slog.Error("push: list devices", "login", login, "err", err)
		return
	}
	for _, d := range devs {
		snd := s.senders[d.Platform]
		if snd == nil {
			continue
		}
		for _, n := range ns {
			n = s.addressed(n, d, login)
			sandbox, err := snd.send(ctx, d, n)
			if errors.Is(err, errGone) {
				slog.Info("push: forgetting a device that no longer accepts notifications", "login", login, "platform", d.Platform)
				_, _ = s.db.Exec(ctx, `DELETE FROM push_devices WHERE token=$1`, d.Token)
				break
			}
			if err != nil {
				slog.Warn("push: send failed", "login", login, "platform", d.Platform, "err", err)
				break
			}
			if sandbox != d.Sandbox {
				d.Sandbox = sandbox
				_, _ = s.db.Exec(ctx, `UPDATE push_devices SET sandbox=$2 WHERE token=$1`, d.Token, sandbox)
			}
		}
	}
}

// addressed tells the phone which of its accounts n is for. The address itself
// is shown only where the preview already shows the sender, so PUSH_PREVIEW=none
// still keeps everything but "New message" away from Apple and Google.
func (s *Service) addressed(n Notification, d Device, login string) Notification {
	n.Account = d.Account
	if d.Multi && (s.preview == "sender" || s.preview == "subject") {
		n.To = login
	}
	return n
}

// Run keeps one mail watcher per account with a registered phone, until ctx ends.
func (s *Service) Run(ctx context.Context) {
	if len(s.senders) == 0 {
		return
	}
	watchers := map[string]context.CancelFunc{}
	defer func() {
		for _, stop := range watchers {
			stop()
		}
	}()
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		logins, err := s.watchedLogins(ctx)
		if err != nil {
			if ctx.Err() == nil {
				slog.Error("push: list watched accounts", "err", err)
			}
		} else {
			for l := range logins {
				if watchers[l] == nil {
					wctx, stop := context.WithCancel(ctx)
					watchers[l] = stop
					go s.watch(wctx, l)
				}
			}
			for l, stop := range watchers {
				if !logins[l] {
					stop()
					delete(watchers, l)
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-s.wake:
		}
	}
}

// clip shortens s to at most n characters and drops control characters.
func clip(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, strings.TrimSpace(s))
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}

// compose turns new inbox messages into notifications, as PUSH_PREVIEW allows.
// More than maxSeparate at once become one summary.
func compose(preview string, emails []email) []Notification {
	const maxSeparate = 3
	if len(emails) == 0 {
		return nil
	}
	if len(emails) > maxSeparate {
		return []Notification{{Body: fmt.Sprintf("You have %d new messages", len(emails))}}
	}
	out := make([]Notification, 0, len(emails))
	for _, e := range emails {
		n := Notification{Body: "New message", ThreadID: e.ThreadID, EmailID: e.ID}
		if preview == "sender" || preview == "subject" {
			n.Title = clip(e.senderName(), 80)
		}
		if preview == "subject" {
			n.Body = clip(e.Subject, 180)
			if n.Body == "" {
				n.Body = "(no subject)"
			}
		}
		out = append(out, n)
	}
	return out
}
