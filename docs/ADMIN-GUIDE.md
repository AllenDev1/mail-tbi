# Admin and user guide

## For admins (Admin → in the web app)

### People

- **Add a person:**
  - Enter their name and main address, plus any extra addresses on any company domain. For example, `priya@thebrilliantideas.com` can also have `priya@nepaler.com`.
  - Set a storage quota and choose whether they are an admin.
  - A password is generated and shown **once**. Give it to the person privately.
- **Reset a password:** set a new one from the person's row. Every device they are signed in on is signed out.
- **Remove a person:** deletes the account and their mail. You cannot remove yourself.
- **Hidden account:** the internal service account (`mailapi@…`) is hidden on purpose. It lets the app work on users' behalf.

### Group addresses

Shared addresses such as `info@nepaler.com` or `support@thebrilliantideas.com` deliver a
copy to every member. Members can reply from the group address when it is also added
to their own addresses.

### Domains

When Cloudflare is connected, every domain in the Cloudflare account is listed automatically,
including new ones you add there later.

- **Set up** (or **Set up all**): prepares the domain and publishes its DNS records in
  Cloudflare. It is safe at any time: mail keeps going where it goes today.
- **Update DNS / Fix DNS**: publishes anything missing or outdated again. Nothing is
  removed, and existing SPF senders and DMARC policies are kept.
- **Switch mail here** (open the domain): moves the domain's mail to this server. It shows
  what will change and warns you first, for example when nobody has an address on the
  domain yet. **Undo switch** puts the previous records back.

The status label shows where mail for each domain goes today: "Not set up", "Ready · mail
still at Zoho", "Ready · no mail yet", "Live here" or "Needs attention". Open a domain to
see every DNS record with its live status.

Domains that aren't on Cloudflare can still be added with **Add domain** at the bottom.
You then copy their records by hand.

See [MIGRATION.md](MIGRATION.md) before switching a domain that still receives mail at Zoho.

### System and audit

The **System & audit** tab shows:

- background job counts, active sessions and the mail host;
- the audit log, which lists every admin action: who did it, what changed, when, and from which IP address.

## For everyone

### Sign in

- **Web:** `https://mail.thebrilliantideas.com`
- **Phone:** the TBI Mail app

Use your full email address. Any of your addresses works.

### Safety labels

- **External**: the message came from outside the company.
- **Red "Be careful" banner**: the sender failed verification, or is pretending to be the company from an outside address. Do not click links, open attachments or reply with passwords. Report it to IT.
- **Amber banner**: the spam filter thinks this message is spam.
- **Images hidden**: outside images are blocked so senders can't track when you open their mail. Click "Show images" only for senders you trust.

Use **Spam** and **Not spam** to train the filter.

### Keyboard shortcuts (web)

| Key | Action |
|---|---|
| `c` | Compose |
| `/` | Search |
| `r` | Reply (in a message) |
| `e` | Archive |
| `#` | Delete |
| `Esc` | Back to the list |
| `Ctrl` + `Enter` | Send |

### Other mail apps

Outlook, Apple Mail and Thunderbird also work. The settings are at the end of [MIGRATION.md](MIGRATION.md).
