# Admin and user guide

## For admins (Admin → in the web app)

### People

- **Add a person:**
  - Enter their name and main address, plus any extra addresses on any company domain. For example, `name@thebrilliantideas.com` can also have `name@nepaler.com`.
  - Set a storage quota and choose whether they are an admin.
  - A password is generated and shown **once**. Give it to the person privately.
- **Reset a password:** set a new one from the person's row. Every device they are signed in on is signed out, and their app passwords are removed. People can also change their own password under **Account security** (click your name, top right).
- **Two-step column:** shows who uses two-step sign-in. **Reset two-step** turns it off for someone who lost their phone *and* their recovery codes. Confirm it is really them first (in person or by phone): the reset signs them out everywhere, and they can sign in with their password alone until they set it up again. Resets are in the audit log.
- **Remove a person:** deletes the account and their mail. You cannot remove yourself.
- **Hidden account:** the internal service account (`mailapi@…`) is hidden on purpose. It lets the app work on users' behalf.

### Two-step sign-in for admins

The admin console only opens after two-step sign-in (`ADMIN_REQUIRE_2FA=true`, the default).
An admin without it sees a message pointing to **Account security**. Turn it on there.
If it is already on, sign out and sign in again with a code.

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

Sessions end after 30 days, or after 7 days without use.

### Account security (click your name, top right)

- **Password:** change it here. Use at least 12 characters. Your other devices are signed out and your app passwords removed, so sign in again with the new password and give your mail apps new app passwords.
- **Two-step sign-in:** after your password, you are also asked for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).
  1. Click **Set up**, confirm your password, and scan the QR code with the app.
  2. Type the code it shows.
  3. Save the 10 **recovery codes** in a password manager or on paper. Each one works once if you lose your phone. They are shown only once.

  To turn it off, you need your password and a code. While it is on, your password no longer works in other mail apps (Outlook, Apple Mail, phone mail apps): give each of them an app password (below).
- **Mail apps:** create an **app password** for each mail app (Outlook, Apple Mail, Thunderbird, your phone's mail app) and enter it in the app instead of your password.
  1. Click **Create app password**, give it a name (such as "Outlook on my laptop") and confirm your password.
  2. Copy the app password into the app. It is shown only once; the server settings are shown next to it.
  3. Remove an app password when you stop using that app or lose the device. Only that app stops working.

  You can have 5 at a time. App passwords do not work for signing in to the web or TBI Mail app.
- **Sign out everywhere:** ends every session on every computer and phone, including this one. Use it after losing a phone or using a shared computer. Mail apps with an app password stay signed in: remove that app password too.

### When a message can't be delivered

If the server refuses a recipient straight away (for example the address does not exist on a
company domain), a red **Not delivered** box lists the address and the reason. The message is
still in **Sent**. For outside addresses, problems found later arrive as a bounce message in your inbox.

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

Outlook, Apple Mail and Thunderbird also work. Use an app password (see **Mail apps** above); with two-step
sign-in on, your own password does not work there. The settings are at the end of [MIGRATION.md](MIGRATION.md).
