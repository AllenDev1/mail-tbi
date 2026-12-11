// Package config loads runtime settings from the environment.
package config

import (
	"fmt"
	"net"
	"os"
	"strings"
	"time"
)

type Config struct {
	Addr         string
	PublicURL    string // https://mail.example.com: used for cookies and JMAP URL rewriting
	DatabaseURL  string
	StalwartURL  string // internal base URL, e.g. http://stalwart:8080
	MailHostname string
	// Service account (Admin role) used for administration and for opening
	// JMAP sessions on behalf of signed-in users. Created by `api provision`.
	ServiceUser string
	ServicePass string
	// Optional: enables one-click DNS setup for domains hosted on Cloudflare.
	// Admins must use two-step sign-in for the admin console (default on).
	AdminRequire2FA bool
	CloudflareToken string
	CloudflareURL   string
	SessionTTL      time.Duration
	// A session unused for this long ends even if SessionTTL has not passed.
	SessionIdle   time.Duration
	SecureCookies bool
	// The address Stalwart sees the API connect from. The service account's
	// password and passwords of users with two-step sign-in only work from it.
	APISourceIP string
}

// Load reads the API configuration. Provisioning (`api provision`) needs only
// part of it and passes requireAll=false.
func Load(requireAll bool) (*Config, error) {
	c := &Config{
		Addr:         env("ADDR", ":8000"),
		PublicURL:    strings.TrimRight(env("PUBLIC_URL", "http://localhost:5173"), "/"),
		DatabaseURL:  os.Getenv("DATABASE_URL"),
		StalwartURL:  strings.TrimRight(env("STALWART_URL", "http://localhost:8080"), "/"),
		MailHostname: os.Getenv("MAIL_HOSTNAME"),
		ServiceUser:  os.Getenv("STALWART_SERVICE_USER"),
		ServicePass:  os.Getenv("STALWART_SERVICE_SECRET"),

		CloudflareToken: os.Getenv("CLOUDFLARE_API_TOKEN"),
		CloudflareURL:   os.Getenv("CLOUDFLARE_API_URL"), // tests point this at a fake
	}
	ttl, err := time.ParseDuration(env("SESSION_TTL", "720h"))
	if err != nil {
		return nil, fmt.Errorf("SESSION_TTL: %w", err)
	}
	c.SessionTTL = ttl
	idle, err := time.ParseDuration(env("SESSION_IDLE", "168h"))
	if err != nil {
		return nil, fmt.Errorf("SESSION_IDLE: %w", err)
	}
	c.SessionIdle = idle
	c.APISourceIP = strings.TrimSpace(os.Getenv("API_SOURCE_IP"))
	if c.APISourceIP != "" && net.ParseIP(c.APISourceIP) == nil {
		return nil, fmt.Errorf("API_SOURCE_IP: %q is not an IP address", c.APISourceIP)
	}
	c.SecureCookies = strings.HasPrefix(c.PublicURL, "https://")
	c.AdminRequire2FA = !strings.EqualFold(os.Getenv("ADMIN_REQUIRE_2FA"), "false")

	required := map[string]string{
		"MAIL_HOSTNAME":           c.MailHostname,
		"STALWART_SERVICE_USER":   c.ServiceUser,
		"STALWART_SERVICE_SECRET": c.ServicePass,
	}
	if requireAll {
		required["DATABASE_URL"] = c.DatabaseURL
	}
	var missing []string
	for name, v := range required {
		if v == "" {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("missing required environment: %s", strings.Join(missing, ", "))
	}
	if len(c.ServicePass) < 24 {
		return nil, fmt.Errorf("STALWART_SERVICE_SECRET must be at least 24 characters")
	}
	return c, nil
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
