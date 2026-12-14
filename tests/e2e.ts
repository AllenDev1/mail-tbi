/**
 * End-to-end smoke test against the dev stack (scripts/dev-up.sh + npm run dev:web).
 * Drives the real shared client (@tbi/jmap) through Vite -> Go API -> Stalwart,
 * exactly like the browser does, and checks the privacy/security guarantees.
 *
 *   ADMIN_PASSWORD=<printed by provision> npx tsx tests/e2e.ts
 *
 * The dev API runs with ADMIN_REQUIRE_2FA=true: the test turns on two-step
 * sign-in for the admin at the start and off again at the end.
 */
import { execSync } from 'node:child_process'
import net from 'node:net'
import tls from 'node:tls'
import { ApiError, JmapClient, TbiApi, type Transport } from '../packages/jmap/src/index'
import { step, totp } from './totp'

const BASE = process.env.BASE_URL ?? 'http://localhost:5199'
const ADMIN = process.env.ADMIN_EMAIL ?? 'boss@tbi.test'
const ADMIN_PW = process.env.ADMIN_PASSWORD ?? ''
const stamp = Date.now().toString(36)
const DOMAIN2 = 'nepaler.test'
const DEV = 'docker compose -f deploy/docker-compose.dev.yml --env-file deploy/.env.dev'
const STALWART = 'http://127.0.0.1:8080' // reached from the host: NOT the API's address
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64')
const status = (p: Promise<unknown>) => p.then(() => 200, (e) => (e instanceof ApiError ? e.status : -1))

let failures = 0
function check(name: string, ok: boolean, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`)
  if (!ok) failures++
}

/** A browser-like session: cookie jar + the CSRF header. */
function session() {
  let cookie = ''
  const t: Transport = {
    baseUrl: BASE,
    headers: () => ({ 'X-TBI-Request': '1', ...(cookie ? { Cookie: cookie } : {}) }),
  }
  const api = new TbiApi(t)
  const mail = new JmapClient(t)
  return {
    api, mail,
    async login(email: string, password: string) {
      return this.post('/api/auth/login', { email, password })
    },
    /** Second step of a two-step sign-in. */
    async verify(challenge: string, code: string) {
      return this.post('/api/auth/login/verify', { challenge, code })
    },
    async post(path: string, body: unknown) {
      const res = await fetch(BASE + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      if (!res.ok) throw new ApiError(res.status, await res.text())
      const c = (res.headers.get('set-cookie') ?? '').split(';')[0]
      if (c) cookie = c
      return res.json()
    },
    cookie: () => cookie,
  }
}

async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 20000): Promise<T | undefined> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await new Promise((r) => setTimeout(r, 700))
  }
  return undefined
}

/** Status of a JMAP session opened straight at Stalwart (as a mail app would, not through the API). */
const atMailServer = (u: string, p: string) =>
  fetch(STALWART + '/jmap/session', { headers: { Authorization: basic(u, p) } }).then((r) => r.status)

/**
 * IMAP LOGIN over TLS, as a mail app does (dev port 1993). Stalwart drops the
 * connection without an answer when the credential is not allowed from this
 * address: that counts as refused.
 */
function imapLogin(user: string, pass: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host: '127.0.0.1', port: 1993, rejectUnauthorized: false })
    let buf = '', sent = false
    s.setTimeout(15000, () => { s.destroy(); reject(new Error('IMAP timeout')) })
    s.on('close', () => resolve(false)) // no effect once resolved
    s.on('data', (d) => {
      buf += d.toString()
      if (!sent && buf.includes('* OK')) {
        sent = true
        buf = ''
        s.write(`a1 LOGIN "${user}" "${pass}"\r\n`)
      } else if (sent && /^a1 (OK|NO|BAD)/m.test(buf)) {
        s.end()
        resolve(/^a1 OK/m.test(buf))
      }
    })
    s.on('error', reject)
  })
}

/** SMTP submission with STARTTLS and AUTH PLAIN (dev port 1587); returns the AUTH reply code, or 0 if the server hung up first. */
function smtpAuth(user: string, pass: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let sock: net.Socket = net.connect(1587, '127.0.0.1')
    let stage = 0, buf = ''
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('SMTP timeout')) }, 15000)
    const fail = (e: Error) => { clearTimeout(timer); reject(e) }
    const onData = (d: Buffer) => {
      buf += d.toString()
      const lines = buf.split('\r\n').filter(Boolean)
      const last = lines[lines.length - 1]
      if (!buf.endsWith('\r\n') || !last || !/^\d{3} /.test(last)) return // reply not complete yet
      const code = Number(last.slice(0, 3))
      buf = ''
      if (stage === 0) { stage = 1; sock.write('EHLO e2e.test\r\n') }
      else if (stage === 1) { stage = 2; sock.write('STARTTLS\r\n') }
      else if (stage === 2) {
        stage = 3
        sock.removeListener('data', onData)
        sock = tls.connect({ socket: sock, rejectUnauthorized: false }, () => sock.write('EHLO e2e.test\r\n'))
        sock.on('data', onData)
        sock.on('error', fail)
        sock.on('close', () => { clearTimeout(timer); resolve(0) })
      } else if (stage === 3) { stage = 4; sock.write(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}\r\n`) }
      else { clearTimeout(timer); sock.end(); resolve(code) }
    }
    sock.on('data', onData)
    sock.on('error', fail)
    sock.on('close', () => { if (stage < 3) { clearTimeout(timer); resolve(0) } })
  })
}

let adminTwoFactor: { recovery: string[] } | undefined

// A promise that never settles (a socket closed without a reply) would end the
// run early with exit code 0: count that as a failure.
let finished = false
process.on('beforeExit', () => {
  if (!finished) {
    console.error('ERROR the test stopped before its last check')
    process.exit(1)
  }
})

async function main() {
  if (!ADMIN_PW) throw new Error('set ADMIN_PASSWORD (printed by `api provision`)')

  // ---- sign-in rules
  const bad = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ADMIN, password: 'wrong-password' }) })
  check('wrong password is rejected', bad.status === 401)
  const svc = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'mailapi@tbi.test%x', password: 'x' }) })
  check('impersonation syntax in login is refused', svc.status === 401)

  const admin = session()
  let first = await admin.login(ADMIN, ADMIN_PW)
  if (first.twoFactorRequired) {
    // Left on by an interrupted run: clear it the way an operator would.
    execSync(`${DEV} exec -T postgres psql -q -U postgres -d tbi -c "DELETE FROM two_factor WHERE login='${ADMIN}'"`)
    first = await admin.login(ADMIN, ADMIN_PW)
  }
  const me = first.user
  check('admin signs in', me.isAdmin === true, JSON.stringify(me))
  check('admin without two-step sign-in is asked to turn it on', me.twoFactorRequired === true)
  check('admin console refused until two-step sign-in is on', (await status(admin.api.users())) === 403)

  // ---- two-step sign-in (TOTP)
  const setup = await admin.api.twoFactorSetup(ADMIN_PW)
  check('setup returns an authenticator URI', setup.uri.startsWith('otpauth://totp/') && setup.uri.includes(setup.secret))
  check('setup needs the password', (await status(admin.api.twoFactorSetup('wrong-' + stamp))) === 400)
  check('a wrong first code does not turn it on', (await status(admin.api.twoFactorEnable(totp(setup.secret, step() - 5)))) === 400)
  const enabledAt = step()
  const { recoveryCodes } = await admin.api.twoFactorEnable(totp(setup.secret, enabledAt))
  adminTwoFactor = { recovery: recoveryCodes }
  check('two-step sign-in on, with 10 recovery codes', recoveryCodes.length === 10 && new Set(recoveryCodes).size === 10)
  check('admin console opens in the confirming session', (await admin.api.users()).length > 0)
  const direct = await fetch(STALWART + '/jmap/session', { headers: { Authorization: basic(ADMIN, ADMIN_PW) } })
  check('with two-step on, the password alone is refused by the mail server', direct.status === 401 || direct.status === 403, `HTTP ${direct.status}`)

  const admin2 = session()
  const step1 = await admin2.login(ADMIN, ADMIN_PW)
  check('password step asks for the code, no session yet', step1.twoFactorRequired === true && !!step1.challenge && !admin2.cookie())
  check('a wrong code is refused', (await status(admin2.verify(step1.challenge, totp(setup.secret, enabledAt - 4)))) === 400)
  const nextCode = totp(setup.secret, enabledAt + 1)
  const signed = await admin2.verify(step1.challenge, nextCode)
  check('the code completes sign-in', signed.user?.login === ADMIN && !signed.user.twoFactorRequired && !!admin2.cookie())
  const replay = await session().login(ADMIN, ADMIN_PW)
  check('a used code cannot be replayed', (await status(session().verify(replay.challenge, nextCode))) === 400)
  check('a challenge cannot be reused', (await status(admin2.verify(step1.challenge, nextCode))) === 400)
  check('the service account cannot reach the mail server from outside the API',
    (await fetch(STALWART + '/jmap/session', { headers: { Authorization: basic('mailapi@tbi.test', process.env.STALWART_SERVICE_SECRET ?? 'dev-service-secret-0123456789abcdef') } })).status === 403)

  const xr = await fetch(BASE + '/api/jmap/', {
    method: 'POST', headers: { Cookie: admin.cookie(), 'X-TBI-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'], methodCalls: [['x:Account/get', { ids: null }, '0']] }),
  })
  check('JMAP proxy refuses server-management methods, even for admins', xr.status === 403, `HTTP ${xr.status}`)

  const noCsrf = await fetch(BASE + '/api/admin/domains', { method: 'POST', headers: { Cookie: admin.cookie(), 'Content-Type': 'application/json' }, body: '{"name":"evil.test"}' })
  check('cookie write without X-TBI-Request is blocked (CSRF)', noCsrf.status === 403)

  // ---- multi-domain administration
  if (!(await admin.api.domains()).some((d) => d.name === DOMAIN2)) await admin.api.addDomain(DOMAIN2)
  const domains = await admin.api.domains()
  check('second domain hosted', domains.some((d) => d.name === DOMAIN2), domains.map((d) => d.name).join(', '))

  const report = await admin.api.checkDomain(DOMAIN2)
  const dkim = report.checks.filter((c) => c.kind === 'DKIM')
  check('DNS report lists DKIM keys from Stalwart', dkim.length >= 2, dkim.map((c) => c.name).join(', '))
  const spf = report.checks.find((c) => c.kind === 'SPF')
  check('SPF recommendation includes the mail host', !!spf?.expected.includes('a:mail.tbi.test'), spf?.expected)

  const alice = `alice.${stamp}@tbi.test`, aliceAlias = `alice.${stamp}@${DOMAIN2}`
  const bob = `bob.${stamp}@${DOMAIN2}`, info = `info.${stamp}@${DOMAIN2}`
  const pw = 'Correct-Horse-' + stamp
  await admin.api.createUser({ email: alice, displayName: 'Alice Test', password: pw, aliases: [aliceAlias], quotaMB: 2048 })
  await admin.api.createUser({ email: bob, displayName: 'Bob Test', password: pw, aliases: [] })
  await admin.api.createGroup({ email: info, title: 'Info desk', members: [alice, bob] })
  const users = await admin.api.users()
  const aliceRow = users.find((u) => u.email === alice)
  check('user created with cross-domain alias', !!aliceRow?.emails.includes(aliceAlias), JSON.stringify(aliceRow?.emails))
  check('service account hidden from People', !users.some((u) => u.email === 'mailapi@tbi.test'))
  check('group address created', (await admin.api.groups()).some((g) => g.email === info))

  // ---- mail flow through the proxy
  const a = session()
  const aMe = (await a.login(aliceAlias, pw)).user // sign in with the alias
  check('sign-in with alias resolves to primary account', aMe.login === alice, aMe.login)
  const boxes = await a.mail.mailboxes()
  check('mailboxes load through JMAP proxy', boxes.some((m) => m.role === 'inbox'), boxes.map((m) => m.role ?? m.name).join(','))

  const subject = `E2E ${stamp} confidential-marker-${stamp}`
  await a.mail.send({
    from: { name: 'Alice', email: aliceAlias }, // send from the second domain
    to: [{ email: bob }], cc: [{ email: info }], subject, text: `Body secret-${stamp}`,
  })
  check('send from alias on second domain', true)

  const b = session()
  await b.login(bob, pw)
  const inbox = await b.mail.mailboxByRole('inbox')
  const got = await waitFor(async () => {
    const r = await b.mail.query({ mailboxId: inbox!.id, text: stamp })
    return r.emails.length ? r.emails : undefined
  })
  check('recipient receives the message', !!got, got ? `${got.length} copy(ies)` : 'timeout')
  if (got) {
    const thread = await b.mail.thread(got[0].threadId)
    const m = thread[0]
    check('From is the alias address', m.from?.[0]?.email === aliceAlias, m.from?.[0]?.email)
    check('body readable via JMAP', JSON.stringify(m.bodyValues).includes(`secret-${stamp}`))
    const ar = m['header:Authentication-Results:asText'] ?? ''
    console.log('      Authentication-Results:', ar.slice(0, 160).replace(/\s+/g, ' '))
    await b.mail.setFlagged([m.id], true)
    await b.mail.archive([m.id])
    const archived = await b.mail.mailboxByRole('archive')
    check('archive creates/uses Archive mailbox', !!archived)
  }
  const sent = await a.mail.mailboxByRole('sent')
  const inSent = sent && (await a.mail.query({ mailboxId: sent.id, text: stamp })).emails.length > 0
  check('copy filed in sender\'s Sent', !!inSent)

  const nobody = `nobody.${stamp}@tbi.test`
  const bounce = await a.mail.send({ from: { name: 'Alice', email: alice }, to: [{ email: nobody }], subject: `to nobody ${stamp}`, text: 'x' })
  check('unknown recipient reported as not delivered', bounce.failed.some((f) => f.email === nobody && f.problem === 'no-such-address' && !!f.reason), JSON.stringify(bounce))

  // ---- the user changes their own password
  const a2 = session()
  await a2.login(alice, pw)
  const newPw = 'Brand-New-Pass-' + stamp
  check('password change needs the current password', (await status(a.api.changePassword('wrong-' + stamp, newPw))) === 400)
  check('password change refuses short passwords', (await status(a.api.changePassword(pw, 'short'))) === 400)
  const aliceApp = await a.api.createAppPassword('Phone ' + stamp, pw)
  await a.api.changePassword(pw, newPw)
  check('a password change removes the app passwords',
    (await atMailServer(alice, aliceApp.password)) === 401 && (await a.api.appPasswords()).appPasswords.length === 0)
  check('other sessions end after a password change', (await fetch(BASE + '/api/jmap/session', { headers: { Cookie: a2.cookie() } })).status === 401)
  check('the session that changed it continues', (await fetch(BASE + '/api/jmap/session', { headers: { Cookie: a.cookie() } })).status === 200)
  check('old password no longer works', (await status(session().login(alice, pw))) === 401)
  check('new password works', !!(await session().login(alice, newPw)).user)

  // ---- encryption at rest: the stored blobs must not contain plaintext
  await new Promise((r) => setTimeout(r, 3000))
  const hits = execSync(
    `docker compose -f deploy/docker-compose.dev.yml --env-file deploy/.env.dev exec -T blobcrypt sh -c "grep -rl 'confidential-marker-${stamp}' /encrypted | wc -l; find /encrypted -type f | wc -l"`,
    { encoding: 'utf8' },
  ).trim().split(/\s+/)
  check('blob store holds files', Number(hits[1]) > 0, `${hits[1]} files`)
  check('no plaintext in encrypted blob store', hits[0] === '0', `${hits[0]} files contain the marker`)

  // ---- admin actions revoke sessions
  const aliceApp2 = await a.api.createAppPassword('Laptop ' + stamp, newPw) // newer than the admin's cached directory
  await admin.api.updateUser(aliceRow!.id, { password: 'Another-Pass-' + stamp })
  const after = await fetch(BASE + '/api/jmap/session', { headers: { Cookie: a.cookie() } })
  check('password reset ends existing sessions', after.status === 401, `HTTP ${after.status}`)
  check('an admin password reset removes the app passwords', (await atMailServer(alice, aliceApp2.password)) === 401)
  const self = users.find((u) => u.email === ADMIN)!
  const selfDel = await fetch(BASE + `/api/admin/users/${self.id}`, { method: 'DELETE', headers: { Cookie: admin.cookie(), 'X-TBI-Request': '1' } })
  check('admin cannot delete own account', selfDel.status === 400)

  const nonAdmin = await fetch(BASE + '/api/admin/users', { headers: { Cookie: b.cookie() } })
  check('non-admin is refused the admin API', nonAdmin.status === 403)

  // ---- one-click domain setup through the (fake) Cloudflare API
  const CF = process.env.FAKE_CF_URL ?? 'http://127.0.0.1:8787'
  await fetch(CF + '/__reset', { method: 'POST' })
  type CfRec = { type: string; name: string; content: string; priority?: number; proxied?: boolean; comment?: string | null }
  const zoneRecs = async (zone: string): Promise<CfRec[]> =>
    ((await (await fetch(CF + '/__state')).json()).result as { name: string; records: CfRec[] }[]).find((z) => z.name === zone)!.records
  // Reads Stalwart directly with the break-glass admin (the service account only works from the API).
  const relaying = async (domain: string) => {
    const r = await fetch(STALWART + '/jmap/', { method: 'POST', headers: { Authorization: basic('admin', 'devadmin-secret'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'], methodCalls: [['x:Domain/get', { ids: null, properties: ['name', 'allowRelaying'] }, '0']] }) })
    return ((await r.json()).methodResponses[0][1].list as { name: string; allowRelaying: boolean }[]).find((d) => d.name === domain)?.allowRelaying
  }

  const FRESH = `fresh-${stamp}.test` // never hosted before: exercises DKIM key generation
  await fetch(CF + '/__zone', { method: 'POST', body: JSON.stringify({ name: FRESH }) })
  const cz = await admin.api.cloudflareZones()
  check('Cloudflare zones listed', cz.connected && cz.zones.length === 6 && !cz.zones.find((z) => z.name === FRESH)?.hosted, cz.zones.map((z) => `${z.name}${z.hosted ? '*' : ''}`).join(', '))

  const px = await admin.api.setupDomain(FRESH)
  const pxr = await zoneRecs(FRESH)
  check('setup hosts a new domain', px.created && (await admin.api.domains()).some((d) => d.name === FRESH))
  check('setup publishes both DKIM keys', pxr.filter((r) => r.name.includes('._domainkey.') && r.content.startsWith('v=DKIM1')).length === 2)
  check('setup publishes SPF, DMARC p=none, IMAP+SMTP SRV, TLS-RPT, autoconfig',
    pxr.some((r) => r.content === 'v=spf1 a:mail.tbi.test ~all') && pxr.some((r) => r.name === `_dmarc.${FRESH}` && r.content.includes('p=none')) &&
    pxr.filter((r) => r.type === 'SRV').length === 2 && pxr.some((r) => r.name === `_smtp._tls.${FRESH}`) &&
    pxr.some((r) => r.name === `autoconfig.${FRESH}` && r.type === 'CNAME' && r.proxied === false),
    px.changes.filter((c) => c.action === 'create').length + ' records created')
  check('records are labelled in Cloudflare', pxr.every((r) => r.comment === 'Managed by TBI Mail'))
  check('no MX added by setup', !pxr.some((r) => r.type === 'MX'))

  await admin.api.setupDomain('tbi.test')
  const tr = await zoneRecs('tbi.test')
  const tbiSpf = tr.filter((r) => r.type === 'TXT' && r.content.replaceAll('"', '').startsWith('v=spf1') && r.name === 'tbi.test')
  check('SPF merged in place, Zoho and Google kept', tbiSpf.length === 1 && /a:mail\.tbi\.test/.test(tbiSpf[0].content) && /zohomail/.test(tbiSpf[0].content) && /_spf\.google/.test(tbiSpf[0].content), tbiSpf[0]?.content)
  check('Zoho MX, DKIM and website records untouched',
    tr.filter((r) => r.type === 'MX').length === 3 && tr.some((r) => r.name === 'zmail._domainkey.tbi.test') &&
    tr.some((r) => r.name === 'www.tbi.test' && r.type === 'CNAME') && tr.some((r) => r.content === '75.2.60.5'))
  check('mail host gets its own SPF', tr.some((r) => r.name === 'mail.tbi.test' && r.type === 'TXT' && r.content === 'v=spf1 a -all'))
  const again = await admin.api.setupDomain('tbi.test')
  check('running setup again changes nothing', again.changes.every((c) => c.action === 'keep'), again.changes.filter((c) => c.action !== 'keep').map((c) => c.action + ' ' + c.name).join(', '))

  await admin.api.setupDomain('jestha.test')
  check('domain still on Zoho relays unknown addresses (split delivery)', (await relaying('jestha.test')) === true)
  const pv = await admin.api.mxPreview('jestha.test')
  check('MX preview warns when no one has an address yet', pv.warnings.some((w) => w.includes('No mailbox')) && pv.currentProvider === 'Zoho' && !pv.live, pv.warnings.length + ' warning(s)')
  await admin.api.switchMx('jestha.test')
  const jmx = (await zoneRecs('jestha.test')).filter((r) => r.type === 'MX')
  check('switch points MX only here', jmx.length === 1 && jmx[0].content === 'mail.tbi.test' && jmx[0].priority === 10)
  check('switch turns split delivery off', (await relaying('jestha.test')) === false)
  check('switch can be undone', (await admin.api.mxPreview('jestha.test')).canUndo)
  await admin.api.undoMx('jestha.test')
  const umx = (await zoneRecs('jestha.test')).filter((r) => r.type === 'MX').map((r) => `${r.priority} ${r.content}`).sort()
  check('undo restores the original MX records', umx.join(',') === '10 mx.zoho.com,20 mx2.zoho.com,50 mx3.zoho.com', umx.join(', '))
  check('undo turns split delivery back on', (await relaying('jestha.test')) === true)
  const audit2 = await admin.api.audit()
  check('DNS changes are audited', ['domain.setup', 'domain.mx.switch', 'domain.mx.undo'].every((a) => audit2.some((e) => e.action === a)))
  const nonAdminDns = await fetch(BASE + '/api/admin/cloudflare', { headers: { Cookie: b.cookie() } })
  check('non-admin cannot use DNS setup', nonAdminDns.status === 403)

  // ---- a member's two-step sign-in, reset by an admin (lost phone)
  const bs = await b.api.twoFactorSetup(pw)
  await b.api.twoFactorEnable(totp(bs.secret))

  // ---- app passwords for mail apps (Bob has two-step sign-in on)
  const appName = 'Thunderbird ' + stamp
  check('app password needs the account password', (await status(b.api.createAppPassword(appName, 'wrong-' + stamp))) === 400)
  check('app password needs a name', (await status(b.api.createAppPassword('   ', pw))) === 400)
  const bApp = await b.api.createAppPassword(appName, pw)
  const bList = await b.api.appPasswords()
  check('app password created, and never shown again',
    bApp.password.length >= 20 && bList.appPasswords.some((x) => x.id === bApp.id && x.name === appName) && !JSON.stringify(bList).includes(bApp.password))
  check('mail app server settings', bList.server.host === 'mail.tbi.test' && bList.server.imapPort === 993 && bList.server.smtpPort === 465)
  check('with two-step on, the password alone fails at IMAP', (await imapLogin(bob, pw)) === false)
  check('a mail app signs in to IMAP with the app password', (await imapLogin(bob, bApp.password)) === true)
  check('a mail app signs in to SMTP with the app password', (await smtpAuth(bob, bApp.password)) === 235)
  check('an app password cannot sign in to the web app', (await status(session().login(bob, bApp.password))) === 401)
  check('an app password cannot stand in for the password', (await status(b.api.changePassword(bApp.password, 'Changed-By-App-' + stamp))) === 400)
  const sneaky = await fetch(STALWART + '/jmap/', {
    method: 'POST', headers: { Authorization: basic(bob, bApp.password), 'Content-Type': 'application/json' },
    body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'], methodCalls: [['x:AppPassword/set', { create: { n: { description: 'sneaky' } } }, '0']] }),
  })
  const sneakyRes = sneaky.ok ? await sneaky.json() : undefined
  check('an app password cannot create more app passwords', sneakyRes?.methodResponses?.[0]?.[0] === 'error', JSON.stringify(sneakyRes?.methodResponses?.[0]?.[1] ?? sneaky.status))
  for (let i = 1; i <= 4; i++) await b.api.createAppPassword(`Spare ${i} ${stamp}`, pw)
  check('at most 5 app passwords', (await status(b.api.createAppPassword('One too many', pw))) === 409)
  await b.api.deleteAppPassword(bApp.id)
  check('a removed app password stops working',
    (await imapLogin(bob, bApp.password)) === false && !(await b.api.appPasswords()).appPasswords.some((x) => x.id === bApp.id))

  const bobRow = (await admin.api.users()).find((u) => u.email === bob)!
  check('admin sees who uses two-step sign-in', bobRow.twoFactor === true)
  await admin.api.resetUserTwoFactor(bobRow.id)
  check('admin reset turns it off', (await admin.api.users()).find((u) => u.email === bob)?.twoFactor === false)
  check('admin reset signs the member out', (await fetch(BASE + '/api/jmap/session', { headers: { Cookie: b.cookie() } })).status === 401)
  check('after reset the member signs in with the password', !!(await session().login(bob, pw)).user)
  check('2FA reset is audited', (await admin.api.audit()).some((e) => e.action === 'user.2fa.reset' && e.target === bob))

  // ---- sign out everywhere
  const b3 = session(), b4 = session()
  await b3.login(bob, pw)
  await b4.login(bob, pw)
  await b3.api.logoutAll()
  const ends = await Promise.all([b3, b4].map((x) => fetch(BASE + '/api/jmap/session', { headers: { Cookie: x.cookie() } }).then((r) => r.status)))
  check('sign out everywhere ends every session', ends.every((c) => c === 401), ends.join(','))

  // cleanup
  for (const u of (await admin.api.users()).filter((u) => u.email.includes(stamp))) await admin.api.deleteUser(u.id)
  for (const g of (await admin.api.groups()).filter((g) => g.email.includes(stamp))) await admin.api.deleteGroup(g.id)
  const audit = await admin.api.audit()
  check('audit log records admin actions', audit.some((e) => e.action === 'user.delete' && e.target === bob))

  // ---- turn the admin's two-step sign-in off again (with a recovery code)
  await admin.api.twoFactorDisable(ADMIN_PW, adminTwoFactor!.recovery[0])
  adminTwoFactor = undefined
  check('two-step sign-in turned off with a recovery code', !(await admin.api.twoFactorStatus()).enabled)
  const back = await fetch(STALWART + '/jmap/session', { headers: { Authorization: basic(ADMIN, ADMIN_PW) } })
  check('the password works at the mail server again', back.status === 200, `HTTP ${back.status}`)

  finished = true
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
  process.exit(failures ? 1 : 0)
}

main().catch((e) => {
  console.error('ERROR', e)
  if (adminTwoFactor) {
    // Leave the dev admin usable for the next run.
    execSync(`${DEV} exec -T postgres psql -q -U postgres -d tbi -c "DELETE FROM two_factor WHERE login='${ADMIN}'"`)
    console.error('(two-step sign-in for the admin removed from the database; its password stays limited to the API until re-provisioned)')
  }
  process.exit(1)
})
