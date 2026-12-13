package auth

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
	"github.com/AllenDev1/mail-tbi/backend/internal/totp"
)

// Self-service account security: password change and two-step sign-in (TOTP).
//
// Two-step sign-in is enforced by this API. To stop the password alone from
// working elsewhere, an account with it turned on has its Stalwart password
// restricted to the server's private network: IMAP/SMTP clients on the
// internet can then no longer sign in with it; only the web and mobile apps
// (through the API) can.

const (
	issuer             = "TBI Mail"
	challengeTTL       = 5 * time.Minute
	challengeAttempts  = 5
	recoveryCodeCount  = 10
	minPasswordLength  = 12
	maxPasswordLength  = 256
	sealKeyContextInfo = "tbi-mail/totp-secret/v1"
)

// CheckPassword is the password policy for every account.
func CheckPassword(p string) error {
	switch {
	case len(p) < minPasswordLength:
		return fmt.Errorf("password must be at least %d characters", minPasswordLength)
	case len(p) > maxPasswordLength:
		return fmt.Errorf("password must be at most %d characters", maxPasswordLength)
	}
	return nil
}

func (s *Service) accountRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/login/verify", s.handleLoginVerify)
	mux.Handle("POST /api/auth/password", s.Require(http.HandlerFunc(s.handlePassword)))
	mux.Handle("GET /api/auth/2fa", s.Require(http.HandlerFunc(s.handle2FAStatus)))
	mux.Handle("POST /api/auth/2fa/setup", s.Require(http.HandlerFunc(s.handle2FASetup)))
	mux.Handle("POST /api/auth/2fa/enable", s.Require(http.HandlerFunc(s.handle2FAEnable)))
	mux.Handle("POST /api/auth/2fa/disable", s.Require(http.HandlerFunc(s.handle2FADisable)))
	s.appPasswordRoutes(mux)
}

// ------------------------------------------------------------- sealing

func (s *Service) aead() (cipher.AEAD, error) {
	key := sha256.Sum256([]byte(sealKeyContextInfo + "\x00" + s.cfg.ServicePass))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (s *Service) seal(plain []byte, login string) ([]byte, error) {
	g, err := s.aead()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return g.Seal(nonce, nonce, plain, []byte(login)), nil
}

func (s *Service) unseal(sealed []byte, login string) ([]byte, error) {
	g, err := s.aead()
	if err != nil {
		return nil, err
	}
	if len(sealed) < g.NonceSize() {
		return nil, errors.New("sealed secret too short")
	}
	return g.Open(nil, sealed[:g.NonceSize()], sealed[g.NonceSize():], []byte(login))
}

// ------------------------------------------------------------- helpers

func (s *Service) twoFactorEnabled(ctx context.Context, login string) (bool, error) {
	var on bool
	err := s.db.QueryRow(ctx, `SELECT enabled FROM two_factor WHERE login=$1`, login).Scan(&on)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return on, err
}

// TwoFactorLogins returns the accounts with two-step sign-in turned on.
func (s *Service) TwoFactorLogins(ctx context.Context) (map[string]bool, error) {
	rows, err := s.db.Query(ctx, `SELECT login FROM two_factor WHERE enabled`)
	if err != nil {
		return nil, err
	}
	logins, err := pgx.CollectRows(rows, pgx.RowTo[string])
	out := map[string]bool{}
	for _, l := range logins {
		out[l] = true
	}
	return out, err
}

func normalizeRecovery(code string) string {
	return strings.ToLower(strings.NewReplacer("-", "", " ", "").Replace(strings.TrimSpace(code)))
}

func hashRecovery(code string) string {
	h := sha256.Sum256([]byte(normalizeRecovery(code)))
	return hex.EncodeToString(h[:])
}

func newRecoveryCodes() (plain, hashed []string, err error) {
	enc := base32.StdEncoding.WithPadding(base32.NoPadding)
	for range recoveryCodeCount {
		b := make([]byte, 7)
		if _, err := rand.Read(b); err != nil {
			return nil, nil, err
		}
		c := strings.ToLower(enc.EncodeToString(b))[:10]
		plain = append(plain, c[:5]+"-"+c[5:])
		hashed = append(hashed, hashRecovery(c))
	}
	return plain, hashed, nil
}

// checkSecondFactor accepts a current authenticator code (once) or an unused
// recovery code (consumed).
func (s *Service) checkSecondFactor(ctx context.Context, login, code string) (bool, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // no-op after commit
	var (
		sealed   []byte
		lastStep int64
		recovery []string
	)
	err = tx.QueryRow(ctx, `SELECT secret, last_step, recovery FROM two_factor WHERE login=$1 AND enabled FOR UPDATE`, login).
		Scan(&sealed, &lastStep, &recovery)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	// The authenticator secret is sealed with a key derived from
	// STALWART_SERVICE_SECRET. If that changed (a restore with a new .env), the
	// app codes cannot be checked, but recovery codes (hashed) still work, so
	// people can get in, turn two-step off and set it up again.
	if secret, err := s.unseal(sealed, login); err != nil {
		slog.Error("two-step secret unreadable: was STALWART_SERVICE_SECRET changed? Recovery codes still work", "login", login, "err", err)
	} else if step, ok := totp.Verify(secret, code, time.Now(), lastStep); ok {
		if _, err := tx.Exec(ctx, `UPDATE two_factor SET last_step=$2 WHERE login=$1`, login, step); err != nil {
			return false, err
		}
		return true, tx.Commit(ctx)
	}
	if h := hashRecovery(code); len(normalizeRecovery(code)) == 10 && slices.Contains(recovery, h) {
		left := slices.DeleteFunc(recovery, func(x string) bool { return x == h })
		if _, err := tx.Exec(ctx, `UPDATE two_factor SET recovery=$2 WHERE login=$1`, login, left); err != nil {
			return false, err
		}
		slog.Info("recovery code used", "login", login, "left", len(left))
		return true, tx.Commit(ctx)
	}
	return false, nil
}

func (s *Service) account(ctx context.Context, login string) (*stalwart.Account, error) {
	s.InvalidateDirectory() // credentials must be current
	d, err := s.Directory(ctx)
	if err != nil {
		return nil, err
	}
	a := d.FindByAddress(login)
	if a == nil {
		return nil, errors.New("account not found")
	}
	return a, nil
}

// ------------------------------------------------------- sign-in, step 2

func (s *Service) newChallenge(ctx context.Context, login, client string) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	token := hex.EncodeToString(b)
	_, err := s.db.Exec(ctx, `INSERT INTO login_challenges(token_hash, login, client, expires_at) VALUES ($1,$2,$3,$4)`,
		hashToken(token), login, client, time.Now().Add(challengeTTL))
	return token, err
}

func (s *Service) handleLoginVerify(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Challenge string `json:"challenge"`
		Code      string `json:"code"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	ip := httpx.ClientIP(r)
	if s.byIP.blocked(ip) {
		httpx.Error(w, http.StatusTooManyRequests, "too many attempts, try again in 15 minutes")
		return
	}
	ctx := r.Context()
	var (
		login, client string
		attempts      int
	)
	err := s.db.QueryRow(ctx, `UPDATE login_challenges SET attempts=attempts+1
		WHERE token_hash=$1 AND expires_at > now() RETURNING login, client, attempts`, hashToken(in.Challenge)).
		Scan(&login, &client, &attempts)
	if errors.Is(err, pgx.ErrNoRows) || attempts > challengeAttempts {
		s.byIP.allow(ip)
		httpx.Error(w, http.StatusBadRequest, "this sign-in has expired; enter your password again")
		return
	} else if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// Per-account limit too: new challenges (one per correct password) must
	// not give unlimited guesses at the code.
	if s.byLogin.blocked("2fa:" + login) {
		httpx.Error(w, http.StatusTooManyRequests, "too many attempts, try again in 15 minutes")
		return
	}
	ok, err := s.checkSecondFactor(ctx, login, in.Code)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if ok {
		s.byLogin.clear("2fa:" + login)
	} else {
		s.byIP.allow(ip)
		s.byLogin.allow("2fa:" + login)
		slog.Warn("two-step code rejected", "login", login, "ip", ip)
		httpx.Error(w, http.StatusBadRequest, "that code is not valid; try the newest code from your authenticator app")
		return
	}
	_, _ = s.db.Exec(ctx, `DELETE FROM login_challenges WHERE token_hash=$1 OR expires_at < now()`, hashToken(in.Challenge))
	s.issue(w, r, &Session{Login: login, Client: client, MFA: true}, ip)
}

// ------------------------------------------------------- password change

func (s *Service) handlePassword(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Current string `json:"current"`
		New     string `json:"new"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	sess := FromContext(r.Context())
	ctx := r.Context()
	if s.byLogin.blocked("reauth:" + sess.Login) {
		httpx.Error(w, http.StatusTooManyRequests, "too many attempts, try again in 15 minutes")
		return
	}
	if err := CheckPassword(in.New); err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.New == in.Current {
		httpx.Error(w, http.StatusBadRequest, "choose a password different from the current one")
		return
	}
	if _, err := s.st.VerifyCredentials(ctx, sess.Login, in.Current); errors.Is(err, stalwart.ErrBadCredentials) {
		s.byLogin.allow("reauth:" + sess.Login)
		httpx.Error(w, http.StatusBadRequest, "the current password is not correct")
		return
	} else if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	a, err := s.account(ctx, sess.Login)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// Also removes the app passwords: mail apps are set up again.
	if err := s.st.SetPassword(ctx, a.ID, in.New); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.InvalidateDirectory()
	// Every other device signs in again with the new password.
	_ = s.RevokeOthers(r)
	slog.Info("password changed", "login", sess.Login)
	w.WriteHeader(http.StatusNoContent)
}

// ------------------------------------------------------ two-step setup

func (s *Service) handle2FAStatus(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	out := map[string]any{"enabled": false, "recoveryCodesLeft": 0}
	var (
		on       bool
		recovery []string
	)
	err := s.db.QueryRow(r.Context(), `SELECT enabled, recovery FROM two_factor WHERE login=$1`, sess.Login).Scan(&on, &recovery)
	if err == nil {
		out["enabled"], out["recoveryCodesLeft"] = on, len(recovery)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// verifyPassword re-checks the signed-in user's password before a security change.
func (s *Service) verifyPassword(w http.ResponseWriter, r *http.Request, password string) bool {
	sess := FromContext(r.Context())
	// Failures only count, as at sign-in: a stolen session cannot guess the
	// password here faster than at the sign-in page.
	if s.byLogin.blocked("reauth:" + sess.Login) {
		httpx.Error(w, http.StatusTooManyRequests, "too many attempts, try again in 15 minutes")
		return false
	}
	if _, err := s.st.VerifyCredentials(r.Context(), sess.Login, password); errors.Is(err, stalwart.ErrBadCredentials) {
		s.byLogin.allow("reauth:" + sess.Login)
		httpx.Error(w, http.StatusBadRequest, "the password is not correct")
		return false
	} else if err != nil {
		httpx.Internal(w, r, err)
		return false
	}
	return true
}

func (s *Service) handle2FASetup(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Password string `json:"password"`
	}
	if !httpx.Decode(w, r, &in) || !s.verifyPassword(w, r, in.Password) {
		return
	}
	sess := FromContext(r.Context())
	if on, err := s.twoFactorEnabled(r.Context(), sess.Login); err != nil {
		httpx.Internal(w, r, err)
		return
	} else if on {
		httpx.Error(w, http.StatusConflict, "two-step sign-in is already on")
		return
	}
	secret, err := totp.NewSecret()
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	sealed, err := s.seal(secret, sess.Login)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if _, err := s.db.Exec(r.Context(), `INSERT INTO two_factor(login, secret) VALUES ($1,$2)
		ON CONFLICT (login) DO UPDATE SET secret=EXCLUDED.secret, last_step=0, recovery='{}', created_at=now()
		WHERE NOT two_factor.enabled`, sess.Login, sealed); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"secret": totp.Encode(secret), "uri": totp.URI(secret, issuer, sess.Login)})
}

func (s *Service) handle2FAEnable(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	ctx := r.Context()
	sess := FromContext(ctx)
	var sealed []byte
	err := s.db.QueryRow(ctx, `SELECT secret FROM two_factor WHERE login=$1 AND NOT enabled`, sess.Login).Scan(&sealed)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusConflict, "start the setup first")
		return
	} else if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	secret, err := s.unseal(sealed, sess.Login)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	step, ok := totp.Verify(secret, in.Code, time.Now(), 0)
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "that code is not valid; check the time on your phone and try the newest code")
		return
	}
	plain, hashed, err := newRecoveryCodes()
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	a, err := s.account(ctx, sess.Login)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if err := s.st.RestrictPassword(ctx, a, stalwart.TrustedSources(s.cfg.APISourceIP)); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if _, err := s.db.Exec(ctx, `UPDATE two_factor SET enabled=TRUE, enabled_at=now(), last_step=$2, recovery=$3 WHERE login=$1`,
		sess.Login, step, hashed); err != nil {
		_ = s.st.RestrictPassword(ctx, a, nil)
		httpx.Internal(w, r, err)
		return
	}
	// This session just proved the second factor; every other one signs in again.
	_, _ = s.db.Exec(ctx, `UPDATE sessions SET mfa=TRUE WHERE token_hash=$1`, sess.tokenHash)
	_ = s.RevokeOthers(r)
	s.InvalidateDirectory()
	slog.Info("two-step sign-in enabled", "login", sess.Login)
	httpx.JSON(w, http.StatusOK, map[string]any{"recoveryCodes": plain})
}

func (s *Service) handle2FADisable(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if !httpx.Decode(w, r, &in) || !s.verifyPassword(w, r, in.Password) {
		return
	}
	ctx := r.Context()
	sess := FromContext(ctx)
	ok, err := s.checkSecondFactor(ctx, sess.Login, in.Code)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "that code is not valid")
		return
	}
	if err := s.ResetTwoFactor(ctx, sess.Login); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	_, _ = s.db.Exec(ctx, `UPDATE sessions SET mfa=FALSE WHERE token_hash=$1`, sess.tokenHash)
	slog.Info("two-step sign-in disabled", "login", sess.Login)
	w.WriteHeader(http.StatusNoContent)
}

// ResetTwoFactor turns two-step sign-in off for an account (user's own choice,
// or an admin helping someone who lost their phone) and lifts the password's
// network restriction.
func (s *Service) ResetTwoFactor(ctx context.Context, login string) error {
	if a, err := s.account(ctx, login); err == nil {
		if err := s.st.RestrictPassword(ctx, a, nil); err != nil {
			return err
		}
	}
	_, err := s.db.Exec(ctx, `DELETE FROM two_factor WHERE login=$1`, login)
	s.InvalidateDirectory()
	return err
}
