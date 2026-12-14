// Command api is the TBI Mail backend: sessions, JMAP proxy, admin console and background jobs.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/AllenDev1/mail-tbi/backend/internal/admin"
	"github.com/AllenDev1/mail-tbi/backend/internal/auth"
	"github.com/AllenDev1/mail-tbi/backend/internal/cloudflare"
	"github.com/AllenDev1/mail-tbi/backend/internal/config"
	"github.com/AllenDev1/mail-tbi/backend/internal/db"
	"github.com/AllenDev1/mail-tbi/backend/internal/httpx"
	"github.com/AllenDev1/mail-tbi/backend/internal/jmap"
	"github.com/AllenDev1/mail-tbi/backend/internal/push"
	"github.com/AllenDev1/mail-tbi/backend/internal/queue"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	if len(os.Args) > 1 && os.Args[1] == "provision" {
		if err := provision(context.Background(), os.Args[2:]); err != nil {
			slog.Error("provision failed", "err", err)
			os.Exit(1)
		}
		return
	}
	if err := run(); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load(true)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool); err != nil {
		return err
	}

	st := stalwart.New(cfg.StalwartURL, cfg.ServiceUser, cfg.ServicePass)
	q := queue.New(pool)
	authSvc := auth.NewService(pool, st, cfg)
	adminSvc := admin.New(pool, st, authSvc, q, cfg.MailHostname, cfg.ServiceUser)
	if cfg.CloudflareToken != "" {
		adminSvc.UseCloudflare(cloudflare.New(cfg.CloudflareURL, cfg.CloudflareToken))
		slog.Info("cloudflare DNS integration enabled")
	}
	proxy, err := jmap.New(st, authSvc)
	if err != nil {
		return err
	}
	pushSvc := push.New(pool, st, authSvc, cfg)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		if err := pool.Ping(r.Context()); err != nil {
			httpx.Error(w, http.StatusServiceUnavailable, "database unavailable")
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	authSvc.Routes(mux)
	proxy.Routes(mux)
	adminSvc.Routes(mux)
	pushSvc.Routes(mux)

	q.Handle("sessions.cleanup", func(ctx context.Context, _ json.RawMessage) error { return authSvc.CleanupExpired(ctx) })
	adminSvc.RegisterJobs(q)
	go pushSvc.Run(ctx)
	go q.Run(ctx, []queue.Recurring{
		{Kind: "sessions.cleanup", Every: time.Hour},
		{Kind: "dns.check", Every: 24 * time.Hour},
	})

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		// No WriteTimeout: JMAP EventSource push streams stay open.
	}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	slog.Info("listening", "addr", cfg.Addr, "public", cfg.PublicURL)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
