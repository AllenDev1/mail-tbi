# Deployment

## 1. Server

- **Size:** 2 vCPU, 4 GB RAM and 40 GB of disk are comfortable. 2 GB of RAM works for a small team. Disk mostly holds Postgres and the local mail cache, because mail bodies live in R2.
- **Disk encryption:** turn on full-disk encryption (LUKS), or at least encrypt the Docker data directory. The mailbox metadata and search index are on this disk.
- **Port 25 must be open in both directions.** Many providers block it by default (DigitalOcean, AWS, and new Hetzner and Vultr accounts). Ask support to unblock it before you choose a provider.
- **Reverse DNS (PTR):** set the server IP's reverse DNS to `mail.thebrilliantideas.com` in the provider's panel. Without it, Gmail and Outlook will reject or junk your mail.
- **Firewall:** open 25, 80, 443, 465, 587, 993 and 4190, plus SSH. Port 8080 (Stalwart's admin) is bound to localhost only. Reach it with `ssh -L 8080:localhost:8080 server`.
- **Software:** Docker Engine with the Compose plugin.
- **Docker networking:** in `/etc/docker/daemon.json` set `{"userland-proxy": false}`, then `systemctl restart docker`. With the userland proxy, connections that arrive over IPv6 reach the containers from the Docker gateway's address, so Stalwart would see every IPv6 client as the same internal IP. Its per-IP limits and automatic bans would then hit everyone at once.
- **Internal network:** the stack uses `10.250.0.0/24`, and the API has the fixed address `10.250.0.10`. Stalwart accepts the service account's password, and the passwords of people with two-step sign-in, **only** from that address. If the range is already used on the host, set `DOCKER_SUBNET` and `API_SOURCE_IP` in `.env`, then run provisioning again.

## 2. DNS for the mail host (Cloudflare)

Add these records. **Leave the existing apex `A` and `www` records alone**: they serve the
website on Netlify.

| Type | Name | Value | Proxy |
|---|---|---|---|
| A | `mail` | VPS IPv4 | **DNS only (grey cloud)** |
| AAAA | `mail` | VPS IPv6 (if any) | DNS only |

SMTP and IMAP cannot pass through Cloudflare's proxy, so the `mail` record must stay grey.
Each mail domain's own records (MX, SPF, DKIM, DMARC) come later, from the admin panel
(see step 5).

## 3. Cloudflare R2

1. Create a bucket, for example `tbi-mail`.
2. Create an API token with Object Read & Write access to **that bucket only**.
3. Put the account ID, bucket name and token credentials in `.env`.

## 4. First install

```sh
git clone <repo> /opt/tbi-mail && cd /opt/tbi-mail/deploy
cp .env.example .env && chmod 600 .env
```

Fill in `.env`:

- Generate random secrets with `openssl rand -base64 32 | tr -d '/+=' | cut -c1-40`. Use only letters and digits.
- Produce the two R2 encryption values with:

  ```sh
  docker run --rm rclone/rclone:1.76.1 obscure 'A-LONG-RANDOM-SECRET'
  ```

- Set `STALWART_RECOVERY_ADMIN=admin:<random secret>` for the install.
- **The offline copy.** Store these three values in two offline places, such as the company password manager and a sealed paper copy:
  - the **original** R2 encryption password and salt (not the obscured values). Without them, nobody can read the mail or the backups stored in R2, including you;
  - `STALWART_SERVICE_SECRET`. People's two-step sign-in secrets are sealed with it. With a different value, their authenticator codes stop working (recovery codes still do), and everyone has to set it up again.

  Everything else in `.env` can be generated again or comes from Cloudflare (see [Disaster recovery](#7-disaster-recovery)).

Then:

```sh
# 1. TLS certificate (port 80 must be free; Nginx is not running yet)
../scripts/renew-certs.sh init

# 2. Start the mail engine with the recovery admin enabled
docker compose up -d --build postgres blobcrypt stalwart

# 3. Configure Stalwart and create your own admin account (the password prints once)
docker compose run --rm provision --admin you@thebrilliantideas.com

# 4. Apply the encrypted blob store and the 587 listener
docker compose restart stalwart
```

Step 3 is safe to re-run. It:

- creates the primary domain;
- sets the hostname and default domain;
- creates the hidden service account, whose password works only from the API's address;
- exempts the API's address from Stalwart's automatic IP ban, because every web and mobile sign-in reaches Stalwart from there (the API applies its own limits per real client IP);
- points storage at the encrypting gateway;
- adds mail-app submission on port 587 (STARTTLS); Stalwart only has 465 by default;
- registers the TLS certificate;
- turns off the AI spam module;
- creates your admin account.

5. Close the break-glass access: empty `STALWART_RECOVERY_ADMIN=` in `.env`. Then start everything:

```sh
docker compose up -d --build
```

6. Set up monitoring ([Monitoring and alerts](#monitoring-and-alerts)), then add the scheduled jobs to the host crontab (`crontab -e`). Each runs through `monitor.sh`, which reports it to Healthchecks:

```
17 3 * * *   /opt/tbi-mail/scripts/monitor.sh certs  /opt/tbi-mail/scripts/renew-certs.sh
41 2 * * *   /opt/tbi-mail/scripts/monitor.sh backup /opt/tbi-mail/scripts/backup.sh
*/5 * * * *  /opt/tbi-mail/scripts/monitor.sh health /opt/tbi-mail/scripts/health.sh
```

The scripts need `bash`, `curl` and `openssl` on the host (all three come with Debian and Ubuntu).

Open `https://mail.thebrilliantideas.com` and sign in. Then open **Account security** (click your name):

- change the printed password;
- turn on two-step sign-in. The admin console stays closed until you do.

`provision` is a separate one-shot service (profile `tools`). It is the only container besides Stalwart that gets `STALWART_RECOVERY_ADMIN`; the API never sees it.

## 5. Add domains

### With Cloudflare (recommended): one click per domain

1. Create a token at Cloudflare → **My Profile → API Tokens → Create token → Custom token**:
   - **Permissions:** `Zone · Zone · Read` and `Zone · DNS · Edit`.
   - **Zone resources:** `Include · All zones`. Domains you add to Cloudflare later are then covered without a new token.
   - **Client IP address filtering:** the server's IP. A stolen token is then useless anywhere else.
2. Put it in `.env` as `CLOUDFLARE_API_TOKEN=…`, then run `docker compose up -d api`.
3. Open **Admin → Domains**. Every Cloudflare domain is listed. Click **Set up** on a domain, or **Set up all**.

**Set up** never changes where mail is delivered. It:

- adds the domain to the mail server, which creates its DKIM keys;
- publishes **DKIM**. The selectors `v1-ed25519-…` and `v1-rsa-…` don't collide with Zoho's `zmail`;
- **merges SPF** into the existing record: `include:zohomail.com` and other senders stay, and `a:mail.thebrilliantideas.com` is added. A domain with no SPF gets one that also allows its current provider;
- adds **DMARC** `p=none` (report-only) **only if the domain has no DMARC record**. An existing policy is never replaced;
- adds IMAP and SMTP auto-discovery (SRV), TLS reporting and Thunderbird `autoconfig`, but only where nothing exists yet;
- turns on **split delivery**: while the domain's MX still points to Zoho, mail from TBI Mail users to an address that isn't here yet is passed on to Zoho instead of bouncing.

Every record it creates is labelled "Managed by TBI Mail" in Cloudflare, and every
change is written to the audit log. Running it again is safe. Use **Update DNS** or
**Fix DNS** whenever the daily check shows a problem.

**Switch mail here** (in the domain's panel) moves the MX when you are ready (see
[MIGRATION.md](MIGRATION.md)):

- It first shows the exact change, and warnings if the domain isn't ready (records missing, or nobody has an address there yet).
- It saves the old MX records, then turns split delivery off.
- **Undo switch** restores the saved records and turns split delivery back on.

Leave the apex `A`/`www` records (the website) and Zoho's `zmail._domainkey`, `zb…`
verification and `include:zohomail.com` alone. Setup never touches them.

### Without Cloudflare

Use **Add domain** at the bottom of **Admin → Domains**. Clicking the domain lists every
record with its value and current status. Copy them into your DNS host, and change MX
only at cut-over.

## 6. Operations

| Task | How |
|---|---|
| Update the app and its images | `git pull && docker compose up -d --build`. Every image is pinned to a version and digest in `docker-compose.yml` and the Dockerfiles; Dependabot proposes updates as pull requests, and CI tests them first. Back up before a Stalwart or Postgres update. |
| Logs | `docker compose logs -f stalwart api` |
| Backups | Nightly encrypted `pg_dump` of both databases to `r2crypt:backups/`, kept for 30 days. Mail bodies are already in R2. |
| List backups | `docker compose exec -T blobcrypt rclone lsl r2crypt:backups` |
| Restore a database on this server | Stop Stalwart and the API first. `docker compose exec -T blobcrypt rclone cat r2crypt:backups/stalwart/<file>.dump \| docker compose exec -T postgres pg_restore -U postgres -d stalwart --clean --if-exists --single-transaction`. On a new server, see [Disaster recovery](#7-disaster-recovery). |
| Emergency admin access | Set `STALWART_RECOVERY_ADMIN` again, run `docker compose up -d stalwart`, then remove it when done. |
| Re-run provisioning (after changing `.env`) | Set `STALWART_RECOVERY_ADMIN`, `docker compose up -d stalwart`, `docker compose run --rm provision`, then empty it again. |
| Admin locked out of two-step sign-in (no phone, no recovery codes) | Another admin uses **Reset two-step**. If there is none: `docker compose exec postgres psql -U postgres -d tbi -c "DELETE FROM two_factor WHERE login='you@…'"`. The password then still works only through the web app until provisioning or an admin password reset. |
| Change `STALWART_SERVICE_SECRET` | Avoid it: everyone's two-step sign-in has to be set up again (they get in with a recovery code, turn it off and on). If you must, re-run provisioning as above and update the offline copy. |
| Stalwart web admin | `ssh -L 8080:localhost:8080 server`, then open http://localhost:8080 |

### Push notifications

The API sends new-mail notifications to the mobile app straight to Apple and Google. Each
platform stays off until its key is in `deploy/push/` (git-ignored). Once the keys are there,
the app asks for permission after sign-in, and people can turn notifications off under
**Account → Notifications**.

**iPhone** (needs the Apple developer account):

1. **Certificates, Identifiers & Profiles → Keys → +**. Tick **Apple Push Notifications
   service (APNs)**, then download `AuthKey_XXXXXXXXXX.p8`. Apple lets you download it once:
   keep a copy with the offline keys.
2. Save it as `deploy/push/apns.p8`. In `.env`, set `APNS_KEY_ID` (the 10 characters in the file
   name) and `APNS_TEAM_ID` (**Membership details**).
3. The app ID `com.thebrilliantideas.mail` needs the Push Notifications capability. EAS turns
   it on when it manages the app's credentials.

**Android** (needs a Firebase project, free):

1. In the [Firebase console](https://console.firebase.google.com), create a project and add an
   Android app with the package `com.thebrilliantideas.mail`. Download `google-services.json`
   into `apps/mobile/` and build the app again.
2. In Google Cloud **IAM → Service accounts**, create an account with only the **Firebase Cloud
   Messaging API Admin** role, then **Keys → Add key → JSON**. Save it as `deploy/push/fcm.json`.
   (Firebase's own *Generate new private key* works too, but that account can do much more.)

Then let the API container read the keys, and restart it:

```sh
sudo chown -R 65532:65532 deploy/push && sudo chmod 700 deploy/push && sudo chmod 400 deploy/push/*
docker compose up -d api
docker compose logs api | grep '"push notifications"'   # shows ios and android true
```

**What a notification shows** is set by `PUSH_PREVIEW` in `.env`. Apple and Google carry
whatever is shown, so the default, `none`, says only "New message". `sender` adds the sender's
name, and `subject` adds the sender and the subject. Only unread mail arriving in the inbox is
announced: not spam, not other folders, not mail older than 15 minutes (such as an import).

### Monitoring and alerts

A server cannot report its own outage, so the alerts come from outside: [Healthchecks.io](https://healthchecks.io)
(free for up to 20 checks). Each scheduled job reports to it when it ends. Healthchecks emails you
when a job fails, and also when a job does not report on time: the server is down, Docker or cron
stopped, or the network is cut.

| Check | Job | What fails it |
|---|---|---|
| `health` | `health.sh`, every 5 minutes | Disk over 85% full (system or Docker's volumes), a container not running, HTTPS or the API (with its database) not answering, SMTP 25 or 587 not answering, a certificate on 443, 25, 465 or 993 expiring within 14 days. Silence means the server is down. |
| `backup` | `backup.sh`, nightly | A database dump that fails or is stored empty. Old backups are then kept, not rotated away. |
| `certs` | `renew-certs.sh`, daily | A failed certificate renewal. |

Set it up once:

1. Create a Healthchecks.io account with an email address **outside** the company domains (a
   personal address), so alerts still arrive when this server is down. That address receives the alerts.
2. In the project's **Settings**, create a **ping key**. Put the project's ping URL in `.env`:
   `MONITOR_PING_URL=https://hc-ping.com/<ping-key>`. Keep it private.
3. Add the crontab lines (section 4). Each check is created on its first ping.
4. Once they appear on the dashboard, set each check's **period** and **grace time**:
   `health` 5 minutes and 10 minutes; `backup` and `certs` 1 day and 2 hours.
5. Test the alert: `scripts/monitor.sh alert-test false` must send you an email within a minute.
   Then delete the `alert-test` check.

Run any check by hand: `scripts/health.sh` prints each result. The thresholds are
`DISK_ALERT_PERCENT` and `CERT_ALERT_DAYS` in `.env`.

## 7. Disaster recovery

Use this when the server is lost. Mail bodies and the nightly database backups are in R2,
encrypted. What you need:

- the **offline copy** (R2 encryption password and salt, `STALWART_SERVICE_SECRET`);
- access to the Cloudflare account, for a new R2 token if the old one is gone.

What is lost: mail that arrived after the last backup. Its encrypted bodies are in R2, but
the mailbox index that points to them is not. Run `backup.sh` more often than nightly if that
window is too long.

1. Prepare a new server as in sections 1 to 3, and point the `mail` DNS record at it. Also update reverse DNS and the SPF `a:` entries if the IP changed.
2. Write `.env` as in section 4:
   - the two R2 encryption values: `rclone obscure` the **original** secrets again. The obscured text comes out different each time; that is expected;
   - `STALWART_SERVICE_SECRET` from the offline copy;
   - every other secret new, and `STALWART_RECOVERY_ADMIN=admin:<random secret>`.
3. Restore. Stalwart must not start before the databases are back:

   ```sh
   ../scripts/renew-certs.sh init
   docker compose up -d postgres blobcrypt
   docker compose exec -T blobcrypt rclone lsl r2crypt:backups   # newest file of each database
   for db in stalwart tbi; do
     f=$(docker compose exec -T blobcrypt rclone lsf r2crypt:backups/$db | sort | tail -1)
     docker compose exec -T blobcrypt rclone cat "r2crypt:backups/$db/$f" \
       | docker compose exec -T postgres pg_restore -U postgres -d $db --exit-on-error --single-transaction
   done
   docker compose up -d --build stalwart
   docker compose run --rm provision          # new service password, API address, certificate
   ```

4. Empty `STALWART_RECOVERY_ADMIN=` and run `docker compose up -d --build`.
5. Add the crontab lines from section 4 (with the same `MONITOR_PING_URL`), then run the smoke test (section 8).

Accounts, passwords, DKIM keys, domains and all mail up to the backup come back as they
were. Mail apps reconnect without changes. Web and phone sessions from before the backup
still work, and other sessions sign in again.

**Restore drill.** `tests/restore-drill.ts` proves all of this end to end:

1. `seed` on the live server creates a drill account with two-step sign-in and a message with an attachment.
2. Run `backup.sh`.
3. Restore onto a scratch server with the steps above.
4. `verify` against the scratch server checks the authenticator code, the message body and that the attachment is byte-identical.
5. `cleanup` on the live server deletes the drill account.

The file's header has the exact commands.

## 8. Before going live: tests to run on the real server

Run the smoke test first. From any machine with Node, it checks HTTPS, autoconfig, sign-in with two-step, web, IMAP and SMTP mail, certificates on 465, and that the server is not an open relay:

```sh
BASE_URL=https://mail.thebrilliantideas.com ADMIN_EMAIL=you@thebrilliantideas.com ADMIN_PASSWORD=… \
  ADMIN_CODE=<current code from your authenticator app> npx tsx tests/smoke.ts
```

It creates two throwaway accounts and deletes them at the end.

Also check that `docker compose up -d`, run a second time, lists every container as `Running`, with nothing recreated.

These cannot be checked on a development machine:

1. **Deliverability:**
   - Send to [mail-tester.com](https://www.mail-tester.com) and aim for 10/10.
   - Send to Gmail and Outlook test accounts, and check SPF, DKIM and DMARC "pass" in the headers.
2. **R2 latency through the gateway:**
   - Open old, uncached messages and large attachments, and time them.
   - If they are slow, raise `BLOB_CACHE_SIZE`.
3. **Memory under load:** import one large mailbox with `scripts/migrate-mailbox.sh` and watch `docker stats`.
4. **Restore drill:** restore last night's backup into a scratch server using only the offline copy of the keys, with `tests/restore-drill.ts` (section 7).
5. **Client addresses:** sign in to IMAP from a phone on mobile data (IPv4 and, if the server has it, IPv6) with a wrong password, and check that `docker compose logs stalwart` shows the phone's real public IP, not `10.250.0.1`. If it shows the gateway, `userland-proxy` is still on (see section 1).
6. **Two-step sign-in:** with it turned on for a test account, IMAP login with that account's password must fail from outside.
7. **Alerts:** run `docker compose stop api`. Within about 15 minutes Healthchecks must email you that `health` is down. Run `docker compose start api` and check the recovery email.

## 9. Dress rehearsal on a workstation

`deploy/rehearsal/compose.rehearsal.yml` runs the production `docker-compose.yml` unchanged,
with three stand-ins: an S3 server on a local volume instead of R2 (so you can inspect what
would leave the server), Let's Encrypt's test CA (Pebble) instead of Let's Encrypt, and ports
on `127.0.0.1` only (3025, 3465, 3587, 3993, 3190, 3080 for Stalwart; 3081 and 3443 for Nginx).

1. Write `deploy/.env` as in section 4, with `MAIL_HOSTNAME=mail.rehearsal.test`, `PRIMARY_DOMAIN=rehearsal.test`, any `R2_ACCOUNT_ID`, and R2 keys of 16 or more characters (the fake S3 refuses shorter ones). Add:

   ```
   COMPOSE_FILE=docker-compose.yml:rehearsal/compose.rehearsal.yml
   COMPOSE_PATH_SEPARATOR=:
   COMPOSE_PROJECT_NAME=tbi-rehearsal
   ```

2. Point certbot at Pebble, then follow section 4 from `renew-certs.sh init` on:

   ```sh
   docker compose up -d pebble
   docker compose run --rm --entrypoint sh certbot -c \
     'printf "server = https://pebble:14000/dir\nno-verify-ssl = true\n" > /etc/letsencrypt/cli.ini'
   ```

3. Run the smoke test with `BASE_URL=https://127.0.0.1:3443 HTTP_URL=http://127.0.0.1:3081 MAIL_HOST=mail.rehearsal.test CONNECT_HOST=127.0.0.1 SMTP_PORT=3025 IMAP_PORT=3993 SUBMISSION_PORT=3587 SMTPS_PORT=3465 INSECURE_TLS=1`.
4. Run `HEALTH_INSECURE_TLS=1 CERT_ALERT_DAYS=3 scripts/health.sh`: every line must be `ok` (Pebble's certificates last 6 days, and its CA is not trusted).
5. Run `backup.sh` and the restore drill (section 7) into a second project. Check that the fake R2 holds only ciphertext: every object starts with `RCLONE`.
6. Remove it all: `docker compose down -v`, then delete `deploy/.env`.

On Windows (Git Bash) also set `MSYS_NO_PATHCONV=1`, so container paths such as `/var/www/acme`
are not rewritten, and `BUILDX_BAKE_ENTITLEMENTS_FS=0` if `docker compose build` asks for
additional privileges.
