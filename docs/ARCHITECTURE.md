# Architecture

```
 Browser / iOS / Android
          │ HTTPS (cookie on web, bearer token on mobile)
          ▼
 ┌──────────────── one small VPS ────────────────────────────────────────┐
 │ Nginx :443 ── /            static web app                             │
 │          └─── /api/*  ──▶  API (Go) ── /api/jmap/* ──▶ Stalwart :8080   │
 │                             │  sign-in, admin, DNS checks, job queue  │
 │                             ▼                                         │
 │                          PostgreSQL ◀── Stalwart (accounts, metadata, │
 │                          (2 databases)    search index, settings)     │
 │                                                                       │
 │ Stalwart :25 :465 :587 :993 :4190  (SMTP, IMAP, Sieve, all domains)   │
 │    │ message bodies and attachments (S3 API)                          │
 │    ▼                                                                  │
 │ blobcrypt (rclone) ── encrypts with company-held key ───────────────────▶ Cloudflare R2
 └───────────────────────────────────────────────────────────────────────┘
```

## Components

| Component | Role | Memory cap |
|---|---|---|
| **Stalwart 1.x** | Mail engine: SMTP in and out, IMAP, JMAP, spam filter, DKIM signing, multiple domains | 768 MB |
| **PostgreSQL 17** | Stalwart's store (settings, accounts, mailbox metadata, full-text index) plus the app database (sessions, jobs, audit log) | 512 MB |
| **blobcrypt** | `rclone serve s3` in front of an rclone `crypt` remote. Stalwart writes ordinary S3 objects, and rclone encrypts the content and file names before upload to R2. It keeps a local read cache for recent mail. | 256 MB |
| **API (Go)** | Sign-in, sessions, the JMAP proxy, the admin API, DNS health checks and a background job queue | 128 MB |
| **Nginx** | TLS, static web app, security headers, reverse proxy | 64 MB |

Everything fits in roughly 1.7 GB of RAM at the caps. Idle use is much lower.

## Decisions

- **Backend: Go** (not Fastify). It is one static binary in a distroless image, uses about 15 MB of RAM, and has few dependencies to patch.
- **Job queue: PostgreSQL** (not BullMQ). Jobs use `FOR UPDATE SKIP LOCKED` with `LISTEN/NOTIFY`, which avoids running Redis. Jobs are deduplicated, retried with exponential backoff, recovered after a crash and pruned after 14 days. Recurring jobs are the session cleanup (hourly) and the DNS health check (daily).
- **Mail protocol: JMAP.** Web and mobile share one TypeScript client (`packages/jmap`). The API proxies JMAP to Stalwart and authenticates as the signed-in user through a hidden service account (`user%service` impersonation). User passwords are checked once at sign-in and are never stored by the API.
- **Push notifications go straight to Apple (APNs) and Google (FCM)**, with no other push service in between. For each account with a registered phone, the API keeps a JMAP push stream open to Stalwart as that account. When new unread mail lands in the inbox, it reads what changed (`Email/changes`) and sends the notification. Each phone belongs to the app session that registered it, so signing out, **Sign out everywhere**, a password change and session expiry all stop its notifications. A phone signed in to several accounts registers once with each account's session. Each registration carries the app's own opaque name for the account, which comes back in the notification so a tap opens the right account; the address itself is shown only when `PUSH_PREVIEW` already shows the sender.
- **Stalwart 1.x keeps its settings in the database.** `deploy/stalwart/config.json` only says where Postgres is. Domains, accounts, the blob store, the TLS certificate and spam settings are written idempotently through Stalwart's management API by the `provision` step (`docker compose run --rm provision`) and by the admin panel.

## Multiple domains

A single host, `mail.thebrilliantideas.com`, serves every domain, so new domains need
no new certificate or server. **Admin → Domains**:

- lists every domain in the Cloudflare account, when a token is set;
- **Set up** creates the domain in Stalwart, which generates DKIM keys (Ed25519 and RSA), and publishes the needed records through the Cloudflare API. Without Cloudflare, the panel lists the records to copy by hand;
- **merges** SPF instead of replacing it. Existing senders such as `include:zohomail.com` are kept, and `a:mail.thebrilliantideas.com` is added. DMARC is created only when missing;
- checks every domain's live DNS daily;
- detects which provider receives mail today (Zoho, Google or Microsoft);
- turns on Stalwart's **split delivery** (`allowRelaying`) until the MX moves. Mail from TBI Mail users to addresses that are still only at Zoho is then relayed there instead of bouncing;
- **Switch mail here** snapshots the old MX records (table `dns_snapshots`), points MX here and turns split delivery off. **Undo** reverses both.

Setup leaves out records this server can't serve yet: CalDAV/CardDAV/JMAP SRV records
(Nginx doesn't route them), POP3 (port closed), and MTA-STS and `autodiscover` (these need
an HTTPS certificate per domain).

A person can own addresses on several domains as aliases of one account. For
example, `name@thebrilliantideas.com` can also hold `name@nepaler.com`. They sign
in with either address and choose the From address when composing. Group addresses
such as `info@nepaler.com` deliver to several people.

The mobile app can also be signed in to several separate accounts at once. Tap your
name in the menu to switch accounts or add one. Each account keeps its own session,
and its own notifications setting; signing out of one leaves the others signed in.

## Security

- **TLS:** TLS 1.2 and 1.3 only.
  - Nginx (OpenSSL 3.5) and Stalwart both negotiate the hybrid post-quantum key exchange X25519MLKEM768 with clients that support it (current browsers). Traffic recorded today cannot be decrypted later even if the elliptic-curve part is broken.
  - The certificate key is ECDSA P-384, following the NSA guidance of December 2026.
  - Stored data uses only symmetric encryption, which that guidance does not affect: XSalsa20-Poly1305 for R2, AES-256-GCM for two-step secrets.
- **Sessions:** random 256-bit tokens, stored only as SHA-256 hashes.
  - The web app uses an HttpOnly, Secure, SameSite=Strict cookie. Every write must also carry the `X-TBI-Request` header (CSRF protection).
  - Mobile apps keep a bearer token in the iOS Keychain or Android Keystore.
  - Each session is checked against the directory every 5 minutes. Removing a person, changing their password or changing their role ends their sessions.
  - Sessions end after 30 days, or after 7 days unused. **Sign out everywhere** ends them all.
- **Two-step sign-in (TOTP, RFC 6238):** optional for everyone, required for the admin console.
  - The secret is sealed with AES-256-GCM, using a key derived from the service secret, so a database dump alone cannot produce codes. That is why the service secret belongs in the offline copy of the keys. With a different one, authenticator codes stop working, and only recovery codes still get people in.
  - Each code works once (replay protection). Ten single-use recovery codes are stored only as hashes.
  - While it is on, the account's Stalwart password is accepted only from the API's address. IMAP and SMTP from the internet then refuse the password alone, so the second step cannot be bypassed through a mail app.
- **App passwords** for mail apps (Outlook, Apple Mail, Thunderbird, phone mail apps):
  - Stalwart generates each one and shows it once. The API creates them as the user (impersonation) after re-checking the account password, so a session alone cannot add one. Stalwart allows 5 per account.
  - They work for IMAP, SMTP, POP3, ManageSieve, CalDAV and CardDAV from anywhere, also with two-step sign-in on.
  - They lack the permissions to manage credentials (`stalwart.AppPasswordDisabled`). The API checks every password with `x:AccountPassword/get`, which needs one of them, so an app password cannot sign in to the web or mobile app, nor stand in for the password when changing it or two-step settings.
  - Changing the password, or an admin resetting it, removes them all.
- **Brute force:** only failures count, so nobody can lock another person out by guessing.
  - 30 failed sign-ins per IP address, 8 per account and IP, and 60 per account from anywhere, each per 15 minutes.
  - Wrong codes, wrong current passwords and re-entered passwords share the per-account limit.
  - Stalwart's own automatic IP ban still protects IMAP and SMTP. The API's address is exempt, because every web sign-in comes from there.
- **Service account:** hidden from the admin panel, cannot be edited there, cannot be used to sign in to the app, and its password is accepted only from the API container's fixed address (`API_SOURCE_IP`).
- **Break-glass admin:** `STALWART_RECOVERY_ADMIN` reaches only Stalwart and the one-shot `provision` service, never the long-running API. Keep it empty in normal operation.
- **JMAP proxy:** forwards only mail methods. Stalwart's server-management API (`x:…`) is refused even for admins: administration goes through the admin endpoints, which are audited. Stalwart's own HTTP endpoints are not published by Nginx, except the exact mail-client autoconfig paths.
- **Reading mail:**
  - HTML mail is sanitized with DOMPurify and rendered in a sandboxed iframe without scripts.
  - Remote images and tracking pixels are blocked until the reader allows them. A Content-Security-Policy inside the frame enforces this in the browser, even for tricks that get past the sanitizer.
  - Links keep only http, https, mailto and tel. Attachments are always downloaded, never displayed inline by the browser.
  - The mobile app shows text only.
- **Phishing warnings:**
  - an **External** label on every outside sender;
  - a red banner when a message fails SPF, DKIM or DMARC, or when an outside sender uses the company's name (for example "The Brilliant Ideas IT" sending from Gmail);
  - an amber banner when the spam filter flagged the message.
- **Spam filter:** Stalwart's built-in filter (DNSBLs, SPF/DKIM/DMARC/ARC checks, Bayes, phishing rules, URL checks), on by default. "Report spam" and "Not spam" train it.

## Privacy and where data lives

| Data | Location | Protection |
|---|---|---|
| Message bodies and attachments | Cloudflare R2 | Encrypted before upload (XSalsa20-Poly1305 with company-held keys). Cloudflare stores only ciphertext and encrypted names. |
| Mailbox metadata, full-text index, accounts | Postgres on the VPS | **Use full-disk encryption on the server.** |
| Local cache of recent messages | VPS disk (`blobcache` volume) | Full-disk encryption |
| Database backups | R2 | Encrypted with the same key (`scripts/backup.sh`) |

No confidential internal mail is sent to outside services:

- The AI spam module (`SpamAi`) is **disabled** by the `provision` step.
- Mail between employees never leaves the server.
- There are no external fonts, analytics or CDNs. The web app's CSP allows only the mail host itself.
- Push notifications to phones pass through Apple or Google. By default (`PUSH_PREVIEW=none`) they say only "New message": no sender, subject or text. An admin can choose to show the sender, or the sender and subject, knowing Apple and Google then carry them.

Two built-in Stalwart features contact the internet without sending message content:

- **Spam rules updates:** Stalwart downloads its spam rules from GitHub.
- **URL shortener checks:** for incoming *external* mail, the spam filter follows up to 10 redirects of shortened links (`maxRedirectUrls`) to check where they lead.

Both are normal for a spam filter. To disable either, change it in Stalwart's admin (Spam filter settings), at the cost of weaker detection.

## Known limits and next phases

See also the project status in the [README](../README.md#status-december-2026).

- Mail that arrives between the last database backup and the loss of the server is lost: its encrypted bodies are in R2, but the index that points to them is not. Back up more often than nightly to shrink that window.
- Monitoring does not cover the mail queue or deliverability (a message stuck in the queue, or the server's IP on a blocklist).
- Push notifications cover new mail in the inbox only (not other folders), and the app icon shows no unread count.
- Attachments can be read and sent on the web. Mobile lists them and sends them to the web app.
- Calendar and contacts: Stalwart already supports CalDAV and CardDAV, but there is no UI for them yet.
