# TBI Mail

Private, self-hosted email for **The Brilliant Ideas** and its other domains
(nepaler.com, nepedu.com, …). It has a company-branded web app, iOS and Android
apps, and an admin panel. Mail data and encryption keys stay under company control,
and there are no per-user fees.

```
apps/web        React + Vite webmail and admin panel
apps/mobile     React Native (Expo) app for iOS and Android
packages/jmap   Shared TypeScript client used by web and mobile
backend         Go API: sign-in, JMAP proxy, administration, job queue
deploy          Docker Compose, Nginx, Postgres and Stalwart configuration
scripts         dev-up, certificates, backups, mailbox migration
tests           End-to-end test, demo data, smoke test and restore drill for real servers
docs            Architecture, deployment, migration from Zoho
```

## Status (December 2026)

**Built and tested in development** (87 end-to-end checks, Go unit tests):

- Webmail with safe HTML reading, phishing labels, image blocking and keyboard shortcuts; admin panel for people, groups, domains and the audit log.
- Several company domains on one server. One-click DNS setup through Cloudflare (DKIM, merged SPF, DMARC), and split delivery with Zoho until a domain's MX moves, with undo.
- Two-step sign-in (required for admins), self-service password change, session limits and "sign out everywhere".
- App passwords for Outlook, Apple Mail, Thunderbird and phone mail apps, so these work with two-step sign-in on.
- Message bodies encrypted with company-held keys before they reach Cloudflare R2. Nightly encrypted database backups.
- Monitoring through Healthchecks.io: failed or missing backups and certificate renewals, disk space, containers, HTTPS and mail ports, certificate expiry, and the server going silent.
- iOS and Android app (Expo), run in simulators only so far.

**Verified in a production dress rehearsal** (the production Compose file on a workstation, with a fake R2 and a test certificate authority):

- smoke test 20/20: HTTPS, autoconfig, web, IMAP and SMTP (587 and 465), no open relay;
- only ciphertext reaches R2;
- certificate issue and renewal;
- full restore of a lost server from R2 plus the offline keys: accounts, two-step sign-in and mail all came back.

See [DEPLOYMENT.md](docs/DEPLOYMENT.md) sections 7 to 9.

**Not done yet:**

- **No production server yet.** The first install, the pre-live tests (deliverability, R2 speed, memory, real client IPs) and a restore drill on the real server are still ahead ([DEPLOYMENT.md](docs/DEPLOYMENT.md)).
- **No domain has moved from Zoho** ([MIGRATION.md](docs/MIGRATION.md)).
- **Mobile:** no store builds yet (needs Apple and Google developer accounts). Push notifications are built, but stay off until the Apple and Firebase keys are added ([DEPLOYMENT.md](docs/DEPLOYMENT.md#push-notifications)).
- **Not built:** calendar and contacts screens. Stalwart already serves CalDAV and CardDAV.

**Decided:**

- Database backups stay nightly. If the server is lost, up to a day of mail received since the last backup can be lost.
- Alerts go through Healthchecks.io to a personal email address outside the company domains, so they still arrive when this server is down.
- Every container image is pinned to a version and digest. Dependabot proposes updates, and GitHub Actions tests each one: Go tests, type checks, the web build, image builds and the end-to-end test against the dev stack.
- Stalwart v1.2.4 is not affected by CVE-2026-81036, the OAuth redirect flaw in Stalwart 0.x up to 0.16.19. Every 1.x release only redirects to a client's registered address.

## Run it locally

You need Docker and Node 22+. Go 1.27+ is needed only to run the backend tests (`cd backend && go test ./...`).

```sh
npm install
scripts/dev-up.sh        # Postgres, Stalwart, encrypting gateway and API; prints an admin password
npm run dev:web          # http://localhost:5199
npx tsx tests/seed.ts    # optional demo users, domains and mail (set ADMIN_PASSWORD first)
ADMIN_PASSWORD=... npx tsx tests/e2e.ts
```

For the mobile app, run `npm run mobile` with `EXPO_PUBLIC_API_URL` pointing at the API:
`http://10.0.2.2:8000` on the Android emulator, or `http://localhost:8000` on the iOS
simulator. The dev API listens on localhost only. To test on a real phone, change its port
mapping in `deploy/docker-compose.dev.yml` and use your computer's LAN IP.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): components, decisions, security and privacy model
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): server, DNS, first install, operations, disaster recovery, pre-live tests, dress rehearsal
- [docs/MIGRATION.md](docs/MIGRATION.md): moving from Zoho while keeping Zoho for automated mail
- [docs/ADMIN-GUIDE.md](docs/ADMIN-GUIDE.md): managing people, groups and domains, and safety labels for users
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): code map, HTTP API, environment variables, jobs, tests, mobile builds
