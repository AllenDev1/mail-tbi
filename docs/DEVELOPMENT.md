# Development reference

## Code map

| Path | What it is |
|---|---|
| `backend/cmd/api/main.go` | API server entry point: config, database migrations, routes, job queue |
| `backend/cmd/api/provision.go` | `api provision [--admin email]`: idempotent Stalwart setup |
| `backend/internal/config` | Environment variables |
| `backend/internal/db` | Postgres pool and SQL migrations (`migrations/*.sql`) |
| `backend/internal/auth` | Sign-in, sessions, CSRF check, rate limiting, directory cache |
| `backend/internal/jmap` | Reverse proxy from `/api/jmap/*` to Stalwart, acting as the signed-in user |
| `backend/internal/admin` | Admin API (people, groups, domains, system, audit log) and DNS checks |
| `backend/internal/stalwart` | Stalwart 1.x management client (JMAP `x:` objects) and DNS zone parser |
| `backend/internal/queue` | PostgreSQL job queue |
| `backend/internal/cloudflare` | Minimal Cloudflare DNS client (zones, records) |
| `backend/internal/admin/dnsplan.go` | Works out which DNS records a domain needs, compared with what Cloudflare holds (no network access, unit-tested) |
| `backend/internal/admin/cfdomains.go` | Set up, switch MX and undo handlers |
| `packages/jmap` | `@tbi/jmap`: TypeScript API and JMAP client, plus formatting and phishing helpers, shared by web and mobile |
| `apps/web/src/components` | `Login`, `MailApp` (layout), `MessageList`, `Reader`, `HtmlFrame` (safe HTML rendering), `Compose`, `Admin` |
| `apps/mobile` | `App.tsx` (navigation and refresh), `src/screens.tsx`, `src/api.ts` (secure token storage), `src/theme.ts` |
| `deploy/` | Compose files (production and development), Nginx, Postgres init, Stalwart `config.json` |
| `scripts/` | `dev-up.sh`, `renew-certs.sh`, `backup.sh`, `migrate-mailbox.sh` |
| `tests/` | `e2e.ts` (end-to-end checks, including the DNS flows), `seed.ts` (demo data), `fake-cloudflare.mjs` (in-memory Cloudflare DNS API used by the dev stack) |

## HTTP API

All routes are under `/api`.

| Method and path | Access | Purpose |
|---|---|---|
| `GET /api/health` | public | Liveness check |
| `POST /api/auth/login` | public | `{email, password, client: "web" \| "mobile"}`. Sets a cookie on web and returns `{token}` on mobile. |
| `POST /api/auth/logout` | signed in | Ends the current session |
| `GET /api/auth/me` | signed in | `{login, displayName, isAdmin, addresses, domains}` |
| `GET /api/jmap/session` | signed in | JMAP session with URLs rewritten to `/api/jmap/...` |
| `* /api/jmap/*` | signed in | JMAP API, upload, download and event source, proxied to Stalwart |
| `GET` / `POST /api/admin/users` | admin | List people, or create one (with aliases, quota and role) |
| `PATCH` / `DELETE /api/admin/users/{id}` | admin | Edit (name, aliases, password, quota, role) or delete |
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

## Environment variables (API)

| Name | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | | App database (`tbi`) |
| `MAIL_HOSTNAME` | yes | | For example `mail.thebrilliantideas.com` |
| `STALWART_SERVICE_USER` | yes | | Hidden service account address |
| `STALWART_SERVICE_SECRET` | yes | | At least 24 characters |
| `STALWART_URL` | | `http://localhost:8080` | |
| `PUBLIC_URL` | | `http://localhost:5173` | Cookies are marked Secure when this starts with `https://` |
| `SESSION_TTL` | | `720h` | |
| `ADDR` | | `:8000` | |
| `CLOUDFLARE_API_TOKEN` | | | Turns on one-click DNS setup. Needs Zone:Read and DNS:Edit on all zones. |
| `CLOUDFLARE_API_URL` | | Cloudflare's API | Points the API at the fake Cloudflare in dev and tests |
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
cd apps/mobile && npx tsc --noEmit
npm run build:web
```

The dev stack runs a fake Cloudflare API (`tests/fake-cloudflare.mjs`) on `127.0.0.1:8787`.
It is seeded like the real account: Zoho MX and SPF, the Netlify website, and domains
that are not set up yet. It accepts:

- `GET /__state`: every record;
- `POST /__reset`: back to the seed;
- `POST /__zone {"name": "x.test"}`: add an empty zone.

The e2e test resets it and adds a new zone on every run.

Without a local Go install, run the backend tests in Docker:
`docker run --rm -v "$PWD/backend:/src" -w /src golang:1-alpine go test ./...`

## Mobile builds

- App IDs: `com.thebrilliantideas.mail` on both iOS and Android. The display name is "TBI Mail".
- The API URL comes from `EXPO_PUBLIC_API_URL`, otherwise from `extra.apiUrl` in `app.json`.
- Build store binaries with EAS:

  ```sh
  npx eas build -p ios
  npx eas build -p android
  ```

  This needs an Expo account plus Apple and Google developer accounts.
