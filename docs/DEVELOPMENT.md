# Development reference

## Code map

| Path | What it is |
|---|---|
| `backend/cmd/api/main.go` | API server entry point: config, database migrations, routes, job queue |
| `backend/cmd/api/provision.go` | `api provision [--admin email]` (the `provision` compose service): idempotent Stalwart setup |
| `backend/internal/auth/account.go` | Password change, two-step sign-in (setup, verify, recovery codes), sign out everywhere |
| `backend/internal/totp/` | RFC 6238 one-time codes |
| `apps/web/src/components/Account.tsx` | Account security page (`#/account`) |
| `backend/internal/config` | Environment variables |
| `backend/internal/db` | Postgres pool and SQL migrations (`migrations/*.sql`) |
| `backend/internal/auth` | Sign-in, sessions, CSRF check, rate limiting, directory cache |
| `backend/internal/jmap` | Reverse proxy from `/api/jmap/*` to Stalwart, acting as the signed-in user |
| `backend/internal/admin` | Admin API (people, groups, domains, system, audit log) and DNS checks |
| `backend/internal/stalwart` | Stalwart 1.x management client (JMAP `x:` objects) and DNS zone parser |
| `backend/internal/queue` | PostgreSQL job queue |
| `backend/internal/push` | Push notifications: phone registration, one JMAP push stream per account with a phone, and senders for APNs and FCM HTTP v1 |
| `backend/internal/cloudflare` | Minimal Cloudflare DNS client (zones, records) |
| `backend/internal/admin/dnsplan.go` | Works out which DNS records a domain needs, compared with what Cloudflare holds (no network access, unit-tested) |
| `backend/internal/admin/cfdomains.go` | Set up, switch MX and undo handlers |
| `packages/jmap` | `@tbi/jmap`: TypeScript API and JMAP client, plus formatting and phishing helpers, shared by web and mobile |
| `apps/web/src/components` | `Login`, `MailApp` (layout), `MessageList`, `Reader`, `HtmlFrame` (safe HTML rendering), `Compose`, `Admin` |
| `apps/mobile` | Expo Router app. `src/app/` holds the screens: `_layout.tsx` (sign-in gate, navigation), `index.tsx` (mailboxes, list, swipe actions), `thread/[id].tsx`, `compose.tsx`, `account.tsx`. `src/lib/` holds `api.ts` (secure token storage), `session.tsx` (refresh, undo window, compose hand-off), `notifications.ts` (push permission, token registration, opening a tapped notification), `actions.ts`, `message.ts`, `files.ts` (attachments) and `theme.ts`; `src/components/` the shared UI |
| `deploy/` | Compose files (production and development), Nginx, Postgres init, Stalwart `config.json`; `rehearsal/` holds the dress-rehearsal override (fake R2, test CA) |
| `scripts/` | `dev-up.sh`, `renew-certs.sh`, `backup.sh`, `health.sh`, `monitor.sh` (reports a job to Healthchecks), `migrate-mailbox.sh` |
| `tests/` | `e2e.ts` (end-to-end checks, including the DNS flows), `seed.ts` (demo data), `fake-cloudflare.mjs` (in-memory Cloudflare DNS API used by the dev stack), `smoke.ts` (checks an installed server from outside), `restore-drill.ts` (proves a backup restores), `totp.ts` (code generator for tests) |

## HTTP API

All routes are under `/api`.

| Method and path | Access | Purpose |
|---|---|---|
| `GET /api/health` | public | Liveness check |
| `POST /api/auth/login` | public | `{email, password, client: "web" \| "mobile"}`. Sets a cookie on web and returns `{token}` on mobile. With two-step sign-in on, returns `{twoFactorRequired: true, challenge}` instead. |
| `POST /api/auth/login/verify` | public | `{challenge, code}`: the authenticator or recovery code. A challenge lasts 5 minutes and allows 5 tries. Then as login. |
| `POST /api/auth/logout` | signed in | Ends the current session |
| `POST /api/auth/logout-all` | signed in | Ends every session of the account |
| `GET /api/auth/me` | signed in | `{login, displayName, isAdmin, twoFactor, twoFactorRequired, addresses, domains}` |
| `POST /api/auth/password` | signed in | `{current, new}`. At least 12 characters. Ends the account's other sessions and removes its app passwords. |
| `GET /api/auth/2fa` | signed in | `{enabled, recoveryCodesLeft}` |
| `POST /api/auth/2fa/setup` | signed in | `{password}` returns `{secret, uri}` (otpauth URI for the QR code) |
| `POST /api/auth/2fa/enable` | signed in | `{code}` returns `{recoveryCodes}` (shown once). Limits the account's Stalwart password to the API's address and ends other sessions. |
| `POST /api/auth/2fa/disable` | signed in | `{password, code}` (a recovery code works too) |
| `GET /api/auth/app-passwords` | signed in | `{appPasswords: [{id, name, createdAt}], server: {host, imapPort, smtpPort, submissionPort}}` |
| `POST /api/auth/app-passwords` | signed in | `{name, password}` returns `{id, name, createdAt, password}` (shown once). 409 at Stalwart's limit of 5. |
| `DELETE /api/auth/app-passwords/{id}` | signed in | Removes one app password |
| `GET /api/jmap/session` | signed in | JMAP session with URLs rewritten to `/api/jmap/...` |
| `* /api/jmap/*` | signed in | JMAP API, upload, download and event source, proxied to Stalwart |
| `GET /api/push/device` | signed in | `{ios, android, registered, preview}`: which platforms the server can notify, whether this session's phone is registered, and `PUSH_PREVIEW` |
| `PUT /api/push/device` | mobile session | `{token, platform: "ios" \| "android"}`: the native APNs or FCM token. Returns `{enabled}`, false when the platform has no credentials. Replaces the session's earlier token. |
| `DELETE /api/push/device` | signed in | Stops notifications to this session's phone. Ending the session does this too. |
| `GET` / `POST /api/admin/users` | admin | List people, or create one (with aliases, quota and role) |
| `PATCH` / `DELETE /api/admin/users/{id}` | admin | Edit (name, aliases, password, quota, role) or delete |
| `DELETE /api/admin/users/{id}/2fa` | admin | Turn off someone's two-step sign-in (lost phone). Ends their sessions. |
| `GET` / `POST /api/admin/groups`, `PATCH` / `DELETE /api/admin/groups/{id}` | admin | Group addresses |
| `GET` / `POST /api/admin/domains` | admin | List or add mail domains |
| `GET /api/admin/domains/{name}/dns` | admin | Required DNS records and their live status |
| `GET /api/admin/cloudflare` | admin | Zones visible to the Cloudflare token: `{connected, zones: [{name, status, hosted}], error?}` |
| `POST /api/admin/domains/{name}/setup` | admin | Host the domain and publish its records in Cloudflare. Returns `{created, changes}`. Never touches MX. |
| `GET /api/admin/domains/{name}/mx` | admin | MX switch preview: `{current, target, live, currentProvider, warnings, canUndo}` |
| `POST /api/admin/domains/{name}/mx` | admin | Save the old MX records, point MX here, turn split delivery off |
| `DELETE /api/admin/domains/{name}/mx` | admin | Undo the last switch |
| `GET /api/admin/system` | admin | Job queue statistics, active session count, mail host |
| `GET /api/admin/audit` | admin | Audit log of admin actions |

**Rules:**

- Web requests that change data (anything other than GET) must send the `X-TBI-Request: 1` header.
- Mobile apps send `Authorization: Bearer <token>`.
- Errors are returned as `{error: "message"}`.
- Admin routes also need a session confirmed with two-step sign-in, unless `ADMIN_REQUIRE_2FA=false`. Otherwise they return 403.
- The JMAP proxy forwards only JMAP core, mail, submission and vacation-response methods. Stalwart's management methods (`x:…`) are refused with 403, even for admins. WebSocket upgrades are refused. Downloads are always sent as attachments, with a sandbox CSP.
- Sign-in limits count failures only: 30 per IP, 8 per account and IP, and 60 per account from anywhere, each per 15 minutes. The same per-account limit covers wrong codes, wrong current passwords and re-entered passwords.

## Environment variables (API)

| Name | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | | App database (`tbi`) |
| `MAIL_HOSTNAME` | yes | | For example `mail.thebrilliantideas.com` |
| `STALWART_SERVICE_USER` | yes | | Hidden service account address |
| `STALWART_SERVICE_SECRET` | yes | | At least 24 characters |
| `STALWART_URL` | | `http://localhost:8080` | |
| `PUBLIC_URL` | | `http://localhost:5173` | Cookies are marked Secure when this starts with `https://` |
| `SESSION_TTL` | | `720h` | Hard limit for a session |
| `SESSION_IDLE` | | `168h` | A session unused this long ends |
| `ADMIN_REQUIRE_2FA` | | `true` | Admin console needs two-step sign-in |
| `API_SOURCE_IP` | | (compose: `10.250.0.10`) | The API's fixed address. The service account's password, and those of people with two-step sign-in, work only from here. Unset means private ranges, which is weaker. |
| `ADDR` | | `:8000` | |
| `CLOUDFLARE_API_TOKEN` | | | Turns on one-click DNS setup. Needs Zone:Read and DNS:Edit on all zones. |
| `CLOUDFLARE_API_URL` | | Cloudflare's API | Points the API at the fake Cloudflare in dev and tests |
| `PUSH_PREVIEW` | | `none` | What a notification shows: `none` ("New message"), `sender`, or `subject` (sender and subject) |
| `APNS_KEY_FILE`, `APNS_KEY_ID`, `APNS_TEAM_ID` | | (compose: `/run/push/apns.p8`) | Apple push key. iOS notifications are off while the file is missing. |
| `APNS_TOPIC` | | `com.thebrilliantideas.mail` | The app's bundle identifier |
| `FCM_CREDENTIALS_FILE` | | (compose: `/run/push/fcm.json`) | Firebase service account key. Android notifications are off while the file is missing. |
| `FCM_API_URL` | | FCM's API | Points the API at a fake FCM in tests |
| `PRIMARY_DOMAIN` | provision | | First domain to create |
| `STALWART_RECOVERY_ADMIN` | provision | | `user:password`, needed only while provisioning |
| `BLOB_S3_ENDPOINT`, `BLOB_BUCKET` | provision | | Switches Stalwart's storage to the encrypting gateway. Refused once accounts exist, unless `FORCE_BLOB_STORE=1`. |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | provision | | Registers the certificate with Stalwart. The key path defaults to the certificate path with `fullchain` replaced by `privkey`. |

## Background jobs

| Job | Schedule | What it does |
|---|---|---|
| `sessions.cleanup` | hourly | Deletes expired sessions |
| `dns.check` | daily | Checks every domain's DNS and stores the result in `domain_health` |

To add a job, register it with `q.Handle("kind", fn)`, then queue it with
`q.Enqueue(ctx, kind, payload, opts)`. Set `DedupeKey` so the same job is not queued twice.

## Working with Stalwart 1.x

- Stalwart's settings are objects reached through JMAP at `POST /jmap/`, using the capability `urn:stalwart:jmap`. Examples: `x:Domain`, `x:Account`, `x:MailingList`, `x:SystemSettings`, `x:BlobStore`, `x:Certificate`, `x:SpamAi`, `x:SpamSettings`.
- The full schema is served at `GET /api/schema` on Stalwart.
- `x:Account` aliases are a map keyed by index (`{"0": {name, domainId, enable}}`). Update the whole map when changing aliases.
- DKIM keys are created automatically for each domain. Read the records from the domain's `dnsZoneFile`, which `stalwart.ParseZone` parses.
- The API acts as a user by authenticating as `user%service-account` with the service account's password. The service account needs the Admin role.

## Tests

```sh
cd backend && go test ./...                          # zone parser, alias logic, SPF merge, provider detection
ADMIN_PASSWORD=... npx tsx tests/e2e.ts             # needs scripts/dev-up.sh and npm run dev:web running
ADMIN_PASSWORD=... npx tsx tests/seed.ts            # demo people and mail
cd apps/mobile && npx tsc --noEmit
npm run build:web
```

`npm run typecheck` checks the web and mobile apps, and `npm run test:e2e` runs the e2e test
(it still needs `ADMIN_PASSWORD`).

GitHub Actions (`.github/workflows/ci.yml`) runs on every push to `main` and every pull request:
gofmt, vet and Go tests; type checks and the web build; a check that every image is pinned
to a digest, and the image builds; and the e2e test against a fresh dev stack. Dependabot
(`.github/dependabot.yml`) opens weekly update pull requests. It leaves Postgres major versions
and the Expo SDK packages (React included) to be upgraded by hand.

For an installed server (staging, the dress rehearsal or production), `tests/smoke.ts` and
`tests/restore-drill.ts` use only public entry points. Their usage is at the top of each
file and in [DEPLOYMENT.md](DEPLOYMENT.md) sections 7 to 9.

The dev stack runs a fake Cloudflare API (`tests/fake-cloudflare.mjs`) on `127.0.0.1:8787`.
It is seeded like the real account: Zoho MX and SPF, the Netlify website, and domains
that are not set up yet. It accepts:

- `GET /__state`: every record;
- `POST /__reset`: back to the seed;
- `POST /__zone {"name": "x.test"}`: add an empty zone.

The e2e test resets it and adds a new zone on every run.

The dev API requires two-step sign-in for admins, like production. The e2e test and the seed
turn it on for `boss@tbi.test` (codes from `tests/totp.ts`) and off again at the end. If a run
is interrupted, the e2e test clears the leftover row next time.

The dev API listens on `127.0.0.1:8000`. If that port is taken, add a line such as
`DEV_API_PORT=8001` to `deploy/.env.dev` (git-ignored) and run `scripts/dev-up.sh` again: the
API container and Vite's proxy both read it. `API_URL` still overrides Vite's target.

Without a local Go install, run the backend tests in Docker:
`docker run --rm -v "$PWD/backend:/src" -w /src golang:1.27.5-alpine go test ./...`

## Mobile builds

- App IDs: `com.thebrilliantideas.mail` on both iOS and Android. The display name is "TBI Mail".
- The API URL comes from `EXPO_PUBLIC_API_URL`, otherwise from `extra.apiUrl` in `app.json`.
  To use the local dev stack (and the `@tbi.test` accounts) from the iOS Simulator, put
  `EXPO_PUBLIC_API_URL=http://127.0.0.1:8000` in `apps/mobile/.env.local` (git-ignored) and
  restart `npx expo start`: the value is read when the server starts.
- Build store binaries with EAS:

  ```sh
  npx eas build -p ios
  npx eas build -p android
  ```

  This needs an Expo account plus Apple and Google developer accounts.
- Push notifications need a development or store build: Expo Go cannot receive them. Android
  builds need `apps/mobile/google-services.json` from Firebase (or `GOOGLE_SERVICES_JSON`
  pointing at it); `app.config.js` adds it when present, and without it the app builds as before
  and **Account → Notifications** says they are not set up. iOS development builds get tokens for
  Apple's sandbox server; the API notices and uses it for those phones.
- To try notifications against the dev stack, put the keys in `deploy/push/` (`apns.p8`,
  `fcm.json`, as on the server; git-ignored) and `APNS_KEY_ID` / `APNS_TEAM_ID` in
  `deploy/.env.dev`, then restart the API. On an Android emulator with Google Play, or a phone on
  USB, forward the API and build with it:

  ```sh
  adb reverse tcp:8000 tcp:8000
  cd apps/mobile && EXPO_PUBLIC_API_URL=http://127.0.0.1:8000 npx expo run:android
  ```

  Sign in as a seeded account, leave the app, and send it mail from another one. The dev API
  shows the sender and subject (`PUSH_PREVIEW=subject`).
