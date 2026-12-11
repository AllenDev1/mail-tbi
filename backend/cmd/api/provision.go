package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/AllenDev1/mail-tbi/backend/internal/admin"
	"github.com/AllenDev1/mail-tbi/backend/internal/config"
	"github.com/AllenDev1/mail-tbi/backend/internal/stalwart"
)

// provision brings a Stalwart server to the state TBI Mail needs. It is
// idempotent: run it after the first start, and again after changing .env.
//
//	docker compose run --rm provision [--admin you@thebrilliantideas.com]
//
// It authenticates with STALWART_RECOVERY_ADMIN ("user:password"), the same
// variable Stalwart reads; remove that variable from .env afterwards.
func provision(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("provision", flag.ExitOnError)
	firstAdmin := fs.String("admin", "", "create this address as the first human administrator (password is printed once)")
	_ = fs.Parse(args)

	cfg, err := config.Load(false)
	if err != nil {
		return err
	}
	recovery := os.Getenv("STALWART_RECOVERY_ADMIN")
	ru, rp, ok := strings.Cut(recovery, ":")
	if !ok || ru == "" || rp == "" {
		return errors.New("STALWART_RECOVERY_ADMIN must be set to user:password while provisioning")
	}
	primary := strings.ToLower(os.Getenv("PRIMARY_DOMAIN"))
	if primary == "" {
		return errors.New("PRIMARY_DOMAIN is required, e.g. thebrilliantideas.com")
	}
	svcLocal, svcDomain, ok := strings.Cut(strings.ToLower(cfg.ServiceUser), "@")
	if !ok || svcDomain != primary {
		return fmt.Errorf("STALWART_SERVICE_USER must be an address on %s, e.g. mailapi@%s", primary, primary)
	}

	st := stalwart.New(cfg.StalwartURL, ru, rp)
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	step := func(msg string, a ...any) { fmt.Printf("  - "+msg+"\n", a...) }
	fmt.Println("Provisioning Stalwart at", cfg.StalwartURL)

	// 1. Primary domain.
	dir, err := st.Directory(ctx)
	if err != nil {
		return fmt.Errorf("cannot reach Stalwart with the recovery admin: %w", err)
	}
	primaryID := dir.DomainID(primary)
	if primaryID == "" {
		// While the domain's MX still points elsewhere (e.g. Zoho), mail from our
		// users to its addresses that are not here yet is passed on to that MX.
		relay := admin.SplitDelivery(ctx, primary, cfg.MailHostname)
		if primaryID, err = st.CreateDomain(ctx, primary, relay); err != nil {
			return fmt.Errorf("create domain %s: %w", primary, err)
		}
		step("created domain %s (DKIM keys generated, split delivery %v)", primary, relay)
	} else {
		step("domain %s exists", primary)
	}

	// 2. Hostname and default domain (used in SMTP greetings and DNS records).
	if err := st.Update(ctx, "x:SystemSettings", "singleton", map[string]any{
		"defaultHostname": cfg.MailHostname,
		"defaultDomainId": primaryID,
	}); err != nil {
		return fmt.Errorf("system settings: %w", err)
	}
	step("hostname %s", cfg.MailHostname)

	// 3. API service account: administration + impersonation. Its password is
	//    accepted only from the API container's fixed address (API_SOURCE_IP),
	//    never from the internet.
	if cfg.APISourceIP == "" {
		step("warning: API_SOURCE_IP is not set; the service account is limited to private networks only")
	}
	svc := dir.FindByAddress(cfg.ServiceUser)
	cred := map[string]any{
		"@type":      "Password",
		"secret":     cfg.ServicePass,
		"allowedIps": stalwart.TrustedSources(cfg.APISourceIP),
	}
	if svc == nil {
		if _, err := st.Create(ctx, "x:Account", map[string]any{
			"@type": "User", "name": svcLocal, "domainId": primaryID,
			"description": "TBI Mail API service account (do not delete)",
			"roles":       stalwart.Variant{Type: "Admin"},
			"credentials": map[string]any{"0": cred},
		}); err != nil {
			return fmt.Errorf("create service account: %w", err)
		}
		step("created service account %s", cfg.ServiceUser)
	} else {
		if err := st.Update(ctx, "x:Account", svc.ID, map[string]any{
			"roles": stalwart.Variant{Type: "Admin"}, "credentials": map[string]any{"0": cred},
		}); err != nil {
			return fmt.Errorf("update service account: %w", err)
		}
		step("service account %s updated", cfg.ServiceUser)
	}

	// 3b. Never auto-ban the API: every web sign-in reaches Stalwart from its
	//     address, so a burst of wrong passwords from users would otherwise
	//     lock everybody out. The API applies its own per-IP limits.
	if cfg.APISourceIP != "" {
		if err := allowAPIAddress(ctx, st, cfg.APISourceIP); err != nil {
			return err
		}
		step("API address %s exempt from Stalwart's automatic IP ban", cfg.APISourceIP)
	}

	// 4. Message storage: encrypted S3 gateway (blobcrypt -> Cloudflare R2).
	if endpoint := os.Getenv("BLOB_S3_ENDPOINT"); endpoint != "" {
		var cur []map[string]any
		if err := st.Get(ctx, "x:BlobStore", []string{"singleton"}, nil, &cur); err != nil {
			return fmt.Errorf("read blob store: %w", err)
		}
		curType, _ := cur[0]["@type"].(string)
		switch curType {
		case "S3":
			step("blob store already S3 (left unchanged)")
		case "Default":
			if len(dir.Accounts) > 1 && os.Getenv("FORCE_BLOB_STORE") == "" {
				return errors.New("refusing to switch the blob store on a server that already has accounts: existing mail would become unreadable (set FORCE_BLOB_STORE=1 only on an empty server)")
			}
			if err := st.Update(ctx, "x:BlobStore", "singleton", map[string]any{
				"@type":            "S3",
				"bucket":           envOr("BLOB_BUCKET", "mail"),
				"region":           map[string]any{"@type": "Custom", "url": endpoint, "region": "auto"},
				"accessKeyId":      map[string]any{"@type": "EnvironmentVariable", "variableName": "BLOB_S3_ACCESS_KEY"},
				"secretKey":        map[string]any{"@type": "EnvironmentVariable", "variableName": "BLOB_S3_SECRET_KEY"},
				"verifyAfterWrite": true,
			}); err != nil {
				return fmt.Errorf("set blob store: %w", err)
			}
			step("blob store -> %s (restart Stalwart to apply)", endpoint)
		default:
			step("blob store is %q (left unchanged)", curType)
		}
	}

	// 4b. Mail-app submission on 587 (STARTTLS). Stalwart's defaults only have
	//     465 (implicit TLS); most clients and our autoconfig also offer 587.
	if added, err := ensureSubmissionListener(ctx, st); err != nil {
		return err
	} else if added {
		step("submission listener on port 587 added (restart Stalwart to apply)")
	} else {
		step("submission listener on port 587 present")
	}

	// 5. TLS certificate issued by certbot, read from files Stalwart can see.
	if certFile := os.Getenv("TLS_CERT_FILE"); certFile != "" {
		var certs []map[string]any
		if err := st.Get(ctx, "x:Certificate", nil, []string{"id"}, &certs); err != nil {
			return fmt.Errorf("list certificates: %w", err)
		}
		if len(certs) == 0 {
			id, err := st.Create(ctx, "x:Certificate", map[string]any{
				"certificate": map[string]any{"@type": "File", "filePath": certFile},
				"privateKey":  map[string]any{"@type": "File", "filePath": envOr("TLS_KEY_FILE", strings.Replace(certFile, "fullchain", "privkey", 1))},
			})
			if err != nil {
				return fmt.Errorf("add certificate: %w", err)
			}
			if err := st.Update(ctx, "x:SystemSettings", "singleton", map[string]any{"defaultCertificateId": id}); err != nil {
				return fmt.Errorf("default certificate: %w", err)
			}
			step("TLS certificate loaded from %s", certFile)
		} else {
			step("TLS certificate present (reloads from file on SIGHUP)")
		}
	}

	// 6. Privacy: keep AI spam classification off (it would send mail to a model provider).
	if err := st.Update(ctx, "x:SpamAi", "singleton", map[string]any{"@type": "Disable"}); err != nil {
		step("warning: could not confirm AI classifier is disabled: %v", err)
	} else {
		step("AI spam classifier disabled")
	}

	// 7. First human administrator.
	if *firstAdmin != "" {
		addr := strings.ToLower(*firstAdmin)
		local, dom, ok := strings.Cut(addr, "@")
		domID := dir.DomainID(dom)
		if dom == primary {
			domID = primaryID
		}
		switch {
		case !ok || domID == "":
			return fmt.Errorf("--admin must be an address on a hosted domain (%s)", primary)
		case dir.FindByAddress(addr) != nil:
			step("%s already exists (unchanged)", addr)
		default:
			pw := randomPassword()
			if _, err := st.Create(ctx, "x:Account", map[string]any{
				"@type": "User", "name": local, "domainId": domID,
				"roles":       stalwart.Variant{Type: "Admin"},
				"credentials": map[string]any{"0": map[string]any{"@type": "Password", "secret": pw}},
			}); err != nil {
				return fmt.Errorf("create admin: %w", err)
			}
			step("created administrator %s with password: %s", addr, pw)
			step("sign in at %s, change it under Account security and turn on two-step sign-in", cfg.PublicURL)
		}
	}

	fmt.Println("Done. Empty STALWART_RECOVERY_ADMIN in .env and run: docker compose up -d")
	return nil
}

func ensureSubmissionListener(ctx context.Context, st *stalwart.Client) (bool, error) {
	var cur []struct {
		Bind map[string]bool `json:"bind"`
	}
	if err := st.Get(ctx, "x:NetworkListener", nil, []string{"bind"}, &cur); err != nil {
		return false, fmt.Errorf("list listeners: %w", err)
	}
	for _, l := range cur {
		for addr := range l.Bind {
			if strings.HasSuffix(addr, ":587") {
				return false, nil
			}
		}
	}
	if _, err := st.Create(ctx, "x:NetworkListener", map[string]any{
		"name": "submission", "protocol": "smtp", "bind": map[string]bool{"[::]:587": true},
		"implicitTls": false, "useTls": true,
	}); err != nil {
		return false, fmt.Errorf("add submission listener: %w", err)
	}
	return true, nil
}

func allowAPIAddress(ctx context.Context, st *stalwart.Client, ip string) error {
	var cur []struct {
		ID      string `json:"id"`
		Address string `json:"address"`
	}
	if err := st.Get(ctx, "x:AllowedIp", nil, []string{"id", "address"}, &cur); err != nil {
		return fmt.Errorf("list allowed IPs: %w", err)
	}
	want := ""
	for k := range stalwart.TrustedSources(ip) {
		want = k
	}
	for _, a := range cur {
		if a.Address == ip || a.Address == want {
			return nil
		}
	}
	if _, err := st.Create(ctx, "x:AllowedIp", map[string]any{
		"address": want, "reason": "TBI Mail API (web and mobile sign-ins)",
	}); err != nil {
		return fmt.Errorf("allow API address: %w", err)
	}
	return nil
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func randomPassword() string {
	b := make([]byte, 15)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}
