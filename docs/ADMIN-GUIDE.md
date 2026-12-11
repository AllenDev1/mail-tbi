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

1. Add the domain.
2. Click the domain to open its DNS records, and copy each record into Cloudflare. Every record shows a status:
   - ✓ means it is correct;
   - otherwise the panel shows the value to set.
3. The status label shows where mail for the domain goes today: Zoho, Google, Microsoft, "No mail yet", or TBI Mail.

See [MIGRATION.md](MIGRATION.md) before changing the MX record of a domain that is still on Zoho.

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
