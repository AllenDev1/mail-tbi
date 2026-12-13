package auth

import (
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

// App passwords for mail apps (Outlook, Apple Mail, Thunderbird, phones). With
// two-step sign-in on, the account's own password works only through the API,
// so each mail app gets its own app password instead. One can be removed
// without changing the password, and none of them works for the web or
// mobile app (stalwart.VerifyCredentials refuses them).

const maxAppPasswordName = 64

type appPasswordOut struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"createdAt"`
	// Password is set only in the response that creates it.
	Password string `json:"password,omitempty"`
}

func (s *Service) appPasswordRoutes(mux *http.ServeMux) {
	mux.Handle("GET /api/auth/app-passwords", s.Require(http.HandlerFunc(s.handleAppPasswords)))
	mux.Handle("POST /api/auth/app-passwords", s.Require(http.HandlerFunc(s.handleAppPasswordCreate)))
	mux.Handle("DELETE /api/auth/app-passwords/{id}", s.Require(http.HandlerFunc(s.handleAppPasswordDelete)))
}

// mailServer is what a mail app needs besides the address and app password.
func (s *Service) mailServer() map[string]any {
	return map[string]any{
		"host":           s.cfg.MailHostname,
		"imapPort":       993, // TLS
		"smtpPort":       465, // TLS
		"submissionPort": 587, // STARTTLS
	}
}

func (s *Service) handleAppPasswords(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	list, err := s.st.AppPasswords(r.Context(), sess.Login)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := make([]appPasswordOut, 0, len(list))
	for _, a := range list {
		out = append(out, appPasswordOut{ID: a.ID, Name: a.Description, CreatedAt: a.CreatedAt})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"appPasswords": out, "server": s.mailServer()})
}

// cleanAppPasswordName trims the name and checks it is short, printable text.
func cleanAppPasswordName(name string) (string, bool) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > maxAppPasswordName {
		return "", false
	}
	for _, c := range name {
		if !unicode.IsPrint(c) {
			return "", false
		}
	}
	return name, true
}

func (s *Service) handleAppPasswordCreate(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	name, ok := cleanAppPasswordName(in.Name)
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "give the app password a name of up to 64 characters, such as \"Outlook on my laptop\"")
		return
	}
	// A session alone (an unlocked computer) must not be enough to mint a
	// credential that keeps working after it ends.
	if !s.verifyPassword(w, r, in.Password) {
		return
	}
	sess := FromContext(r.Context())
	ap, secret, err := s.st.CreateAppPassword(r.Context(), sess.Login, name)
	if errors.Is(err, stalwart.ErrAppPasswordLimit) {
		httpx.Error(w, http.StatusConflict, "you have the most app passwords allowed; remove one you no longer use first")
		return
	} else if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	slog.Info("app password created", "login", sess.Login, "name", name, "ip", httpx.ClientIP(r))
	httpx.JSON(w, http.StatusCreated, appPasswordOut{ID: ap.ID, Name: name, CreatedAt: ap.CreatedAt, Password: secret})
}

func (s *Service) handleAppPasswordDelete(w http.ResponseWriter, r *http.Request) {
	sess := FromContext(r.Context())
	err := s.st.DeleteAppPassword(r.Context(), sess.Login, r.PathValue("id"))
	if errors.Is(err, stalwart.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "no such app password")
		return
	} else if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	slog.Info("app password removed", "login", sess.Login, "id", r.PathValue("id"), "ip", httpx.ClientIP(r))
	w.WriteHeader(http.StatusNoContent)
}
