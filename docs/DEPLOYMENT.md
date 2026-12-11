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
docker compose run --rm provision --admin allen@thebrilliantideas.com

# 4. Apply the encrypted blob store
docker compose restart stalwart
```

Step 3 is safe to re-run. It:

- creates the primary domain;
- sets the hostname and default domain;
- creates the hidden service account, whose password works only from the API's address;
- exempts the API's address from Stalwart's automatic IP ban, because every web and mobile sign-in reaches Stalwart from there (the API applies its own limits per real client IP);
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
| Update the app | `git pull && docker compose up -d --build` |
| Upgrade Stalwart | Read its release notes, change `STALWART_VERSION`, run `docker compose up -d stalwart`. Back up first. |
| Logs | `docker compose logs -f stalwart api` |
| Backups | Nightly encrypted `pg_dump` of both databases to `r2crypt:backups/`, kept for 30 days. Mail bodies are already in R2. |
| Restore a database | `docker compose exec -T blobcrypt rclone cat r2crypt:backups/stalwart/<file>.dump \| docker compose exec -T postgres pg_restore -U postgres -d stalwart --clean` |
| Emergency admin access | Set `STALWART_RECOVERY_ADMIN` again, run `docker compose up -d stalwart`, then remove it when done. |
| Re-run provisioning (after changing `.env`) | Set `STALWART_RECOVERY_ADMIN`, `docker compose up -d stalwart`, `docker compose run --rm provision`, then empty it again. |
| Admin locked out of two-step sign-in (no phone, no recovery codes) | Another admin uses **Reset two-step**. If there is none: `docker compose exec postgres psql -U postgres -d tbi -c "DELETE FROM two_factor WHERE login='you@…'"`. The password then still works only through the web app until provisioning or an admin password reset. |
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
5. **Client addresses:** sign in to IMAP from a phone on mobile data (IPv4 and, if the server has it, IPv6) with a wrong password, and check that `docker compose logs stalwart` shows the phone's real public IP, not `10.250.0.1`. If it shows the gateway, `userland-proxy` is still on (see section 1).
6. **Two-step sign-in:** with it turned on for a test account, IMAP login with that account's password must fail from outside.
