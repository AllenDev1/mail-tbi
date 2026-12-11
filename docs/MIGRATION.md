# Migrating from Zoho (and keeping Zoho for automated mail)

Today all mail for `thebrilliantideas.com` is received by Zoho (MX `mx.zoho.com`,
`mx2.zoho.com`, `mx3.zoho.com`). Some applications also **send** through Zoho SMTP.
The plan moves people's mailboxes to TBI Mail while those applications keep sending
through Zoho, so nothing breaks.

## Applications that send through Zoho SMTP

These were found in local project folders. Check the production servers too.

| Project | Where the SMTP settings live | Sender |
|---|---|---|
| digital-buy | `server/.env`, plus `server/send-test-email.ts` | Zoho SMTP, company address |
| dream-jestha | `web-jestha/.env`, `web-jestha/backend/.env` | Zoho SMTP, company address |
| kaihatsusha | `.env` (`.env.prod.example` on production) | Zoho SMTP, company address |

The senders found were `info@` and `dev@thebrilliantideas.com`. Other domains may
have more: search each server's environment for `zoho`.

## How coexistence works

- **Zoho keeps sending.** Its permission to send comes from SPF (`include:zohomail.com`) and its DKIM key (`zmail._domainkey`). The admin panel's SPF merge keeps both, so the applications above keep working unchanged.
- **TBI Mail receives.** After the MX switch, replies, bounces and contact-form answers to `info@` and `dev@` arrive in TBI Mail. **Create those addresses in TBI Mail before the switch.** Make each one a person's mailbox or a group address that delivers to the right people.
- **Later, optionally:** move each application to TBI Mail's own SMTP and drop Zoho:

  ```
  host: mail.thebrilliantideas.com
  port: 587 (STARTTLS)
  user: a dedicated account, for example noreply@ or info@
  ```

  Then remove `include:zohomail.com` and Zoho's DNS records.

Verify with one test message from each application right after the MX switch. Zoho
keeps accepting authenticated SMTP while the mailbox exists in Zoho, but confirm it
on your plan.

## Steps

### 1. Prepare (no user impact)

1. Deploy the server ([DEPLOYMENT.md](DEPLOYMENT.md)).
2. In **Admin → Domains**, click **Set up all**. Every domain gets DKIM, the merged SPF and DMARC `p=none`, and MX is untouched (see [DEPLOYMENT.md](DEPLOYMENT.md#5-add-domains)).
3. Create every person in **Admin → People** with the same address they have today, including aliases on other domains. Create group addresses such as `info@`. The generated password is shown once. Keep it for step 4.
4. Run a bulk copy for each mailbox. It is safe to repeat:

   ```sh
   scripts/migrate-mailbox.sh priya@thebrilliantideas.com
   ```

   - It asks for the Zoho password, which should be an app-specific password with IMAP enabled for that user.
   - It also asks for the new password set in step 3.
   - Spam and trash are skipped.

5. Pilot: one or two people use the web and mobile apps on copied mail. While MX still
   points to Zoho, new outside mail keeps arriving in Zoho.

   Mail **between** TBI Mail users is delivered locally. Mail from them to colleagues
   who aren't in TBI Mail yet is passed on to Zoho (split delivery), so nothing bounces.

### 2. Cut over (one domain at a time)

1. **A day before:** lower the MX record's TTL to 300 seconds in Cloudflare.
2. **Switch MX:** in **Admin → Domains**, open the domain and click **Switch mail here**.
   Read the warnings, then confirm. Without Cloudflare, replace the Zoho MX records by
   hand with a single record: `MX 10 mail.thebrilliantideas.com`.
3. Run `scripts/migrate-mailbox.sh` again for every mailbox. This catch-up copies what arrived in Zoho in the meantime.
4. Hand out passwords. People sign in at `https://mail.thebrilliantideas.com` or in the
   app, then open **Account security** (click their name) to change their password and,
   ideally, turn on two-step sign-in. Do this after the last `migrate-mailbox.sh` run for
   that person: once two-step sign-in is on, their password works only through the TBI
   Mail apps, not over IMAP.
5. Send a test from each application that uses Zoho SMTP.
6. Watch DMARC reports for 2–4 weeks, then tighten DMARC to `p=quarantine`.

Repeat for nepaler.com, nepedu.com and the other domains. Domains that have no mail
today can switch MX immediately after their DNS check is green.

### 3. Roll back if needed

Click **Undo switch** in the domain's panel. It puts the saved Zoho MX records back.
Without Cloudflare, re-create them by hand. Zoho still holds everything up to the switch, and
anything that arrived in TBI Mail afterwards can be copied back with imapsync, using
the same script with its source and destination swapped.

## Settings for other mail apps (Outlook, Apple Mail, Thunderbird)

| | Server | Port | Security |
|---|---|---|---|
| IMAP | mail.thebrilliantideas.com | 993 | SSL/TLS |
| SMTP | mail.thebrilliantideas.com | 465 (SSL/TLS) or 587 (STARTTLS) | Required |

The user name is the full email address. Thunderbird and Apple Mail detect these settings automatically.
These apps cannot be used by people who turned on two-step sign-in.
