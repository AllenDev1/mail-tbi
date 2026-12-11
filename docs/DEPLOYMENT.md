# Deployment

## 1. Server

- **Size:** 2 vCPU, 4 GB RAM and 40 GB of disk are comfortable. 2 GB of RAM works for a small team. Disk mostly holds Postgres and the local mail cache, because mail bodies live in R2.
- **Disk encryption:** turn on full-disk encryption (LUKS), or at least encrypt the Docker data directory. The mailbox metadata and search index are on this disk.
- **Port 25 must be open in both directions.** Many providers block it by default (DigitalOcean, AWS, and new Hetzner and Vultr accounts). Ask support to unblock it before you choose a provider.
- **Reverse DNS (PTR):** set the server IP's reverse DNS to `mail.thebrilliantideas.com` in the provider's panel. Without it, Gmail and Outlook will reject or junk your mail.
- **Firewall:** open 25, 80, 443, 465, 587, 993 and 4190, plus SSH. Port 8080 (Stalwart's admin) is bound to localhost only. Reach it with `ssh -L 8080:localhost:8080 server`.
- **Software:** Docker Engine with the Compose plugin.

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
  docker run --rm rclone/rclone obscure 'A-LONG-RANDOM-SECRET'
  ```

  Store the **original** secrets in two offline places, such as the company password manager and a sealed paper copy. Without them, nobody can read the mail stored in R2, including you.
- Set `STALWART_RECOVERY_ADMIN=admin:<random secret>` for the install.

Then:

```sh
# 1. TLS certificate (port 80 must be free; Nginx is not running yet)
../scripts/renew-certs.sh init

# 2. Start the mail engine with the recovery admin enabled
docker compose up -d --build postgres blobcrypt stalwart

# 3. Configure Stalwart and create your own admin account (the password prints once)
docker compose run --rm api provision --admin allen@thebrilliantideas.com

# 4. Apply the encrypted blob store
docker compose restart stalwart
```

Step 3 is safe to re-run. It:

- creates the primary domain;
- sets the hostname and default domain;
- creates the hidden service account;
- points storage at the encrypting gateway;
- registers the TLS certificate;
- turns off the AI spam module;
- creates your admin account.

5. Close the break-glass access: empty `STALWART_RECOVERY_ADMIN=` in `.env`. Then start everything:

```sh
docker compose up -d --build
```

6. Add the scheduled jobs to the host crontab (`crontab -e`):

```
17 3 * * * /opt/tbi-mail/scripts/renew-certs.sh
41 2 * * * /opt/tbi-mail/scripts/backup.sh
```

Open `https://mail.thebrilliantideas.com` and sign in.

## 5. Add domains

In **Admin → Domains**, add `thebrilliantideas.com` (already present), `nepaler.com`,
`nepedu.com` and any others. Clicking a domain lists every record with its
current status.

Records you can publish **right away**, without affecting current mail:

- **DKIM** (`v1-ed25519-…._domainkey`, `v1-rsa-…._domainkey`). These selector names do not collide with Zoho's `zmail._domainkey`.
- **SPF.** The panel shows the merged value: it keeps `include:zohomail.com` and any other senders, and adds `a:mail.thebrilliantideas.com`.
- **DMARC.** Start with `v=DMARC1; p=none; rua=mailto:postmaster@<domain>` to collect reports. Move to `p=quarantine` once the reports show only legitimate senders.

Records to change **only at cut-over** (see [MIGRATION.md](MIGRATION.md)):

- **MX** → `mail.thebrilliantideas.com`.

Keep Zoho's records (`zmail._domainkey`, the `zb…` verification CNAME and `include:zohomail.com`) for as long as anything still sends through Zoho.

The daily DNS check records each domain's state, and the panel shows it.

## 6. Operations

| Task | How |
|---|---|
| Update the app | `git pull && docker compose up -d --build` |
| Upgrade Stalwart | Read its release notes, change `STALWART_VERSION`, run `docker compose up -d stalwart`. Back up first. |
| Logs | `docker compose logs -f stalwart api` |
| Backups | Nightly encrypted `pg_dump` of both databases to `r2crypt:backups/`, kept for 30 days. Mail bodies are already in R2. |
| Restore a database | `docker compose exec -T blobcrypt rclone cat r2crypt:backups/stalwart/<file>.dump \| docker compose exec -T postgres pg_restore -U postgres -d stalwart --clean` |
| Emergency admin access | Set `STALWART_RECOVERY_ADMIN` again, run `docker compose up -d stalwart`, then remove it when done. |
| Stalwart web admin | `ssh -L 8080:localhost:8080 server`, then open http://localhost:8080 |

## 7. Before going live: tests to run on the real server

These cannot be checked on a development machine:

1. **Deliverability:**
   - Send to [mail-tester.com](https://www.mail-tester.com) and aim for 10/10.
   - Send to Gmail and Outlook test accounts, and check SPF, DKIM and DMARC "pass" in the headers.
2. **R2 latency through the gateway:**
   - Open old, uncached messages and large attachments, and time them.
   - If they are slow, raise `BLOB_CACHE_SIZE`.
3. **Memory under load:** import one large mailbox with `scripts/migrate-mailbox.sh` and watch `docker stats`.
4. **Restore drill:** restore last night's backup into a scratch server using only the offline copy of the keys.
