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
tests           End-to-end test and demo data seeding
docs            Architecture, deployment, migration from Zoho
```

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
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): server, DNS, first install, operations
- [docs/MIGRATION.md](docs/MIGRATION.md): moving from Zoho while keeping Zoho for automated mail
- [docs/ADMIN-GUIDE.md](docs/ADMIN-GUIDE.md): managing people, groups and domains, and safety labels for users
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): code map, HTTP API, environment variables, jobs, tests, mobile builds
