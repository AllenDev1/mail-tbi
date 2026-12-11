/**
 * Smoke test for an installed server (staging, the dress rehearsal, or production
 * before cut-over). It uses only public entry points: HTTP(S), IMAP and SMTP.
 *
 *   BASE_URL=https://mail.example.com ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=... \
 *     npx tsx tests/smoke.ts
 *
 * If the admin uses two-step sign-in, add ADMIN_CODE=<current code from the app> (or
 * ADMIN_TOTP_SECRET); otherwise the test turns it on and off again.
 * Optional: HTTP_URL, MAIL_HOST, IMAP_PORT (993),
 * SMTP_PORT (25), SUBMISSION_PORT (587), SMTPS_PORT (465), CONNECT_HOST, INSECURE_TLS=1 (test CA, as in
 * the rehearsal).
 * It creates two throwaway accounts on the admin's domain and deletes them at the end.
 */
import tls from 'node:tls'
import net from 'node:net'
import { ApiError, JmapClient, TbiApi, type Transport } from '../packages/jmap/src/index'
import { totp } from './totp'

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d
  if (v === undefined) throw new Error(`set ${k}`)
  return v
}
const BASE = env('BASE_URL').replace(/\/$/, '')
const HTTP = env('HTTP_URL', BASE.replace(/^https:/, 'http:'))
const ADMIN = env('ADMIN_EMAIL')
const ADMIN_PW = env('ADMIN_PASSWORD')
const DOMAIN = ADMIN.split('@')[1]
const MAIL_HOST = env('MAIL_HOST', new URL(BASE).hostname)
// Where to connect for IMAP/SMTP, when it differs from the name on the certificate (rehearsal).
const CONNECT_HOST = env('CONNECT_HOST', MAIL_HOST)
const INSECURE = process.env.INSECURE_TLS === '1'
if (INSECURE) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const stamp = Date.now().toString(36)

let failures = 0
function check(name: string, ok: boolean, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`)
  if (!ok) failures++
}
const status = (p: Promise<unknown>) => p.then(() => 200, (e) => (e instanceof ApiError ? e.status : -1))

function session() {
  let cookie = ''
  const t: Transport = { baseUrl: BASE, headers: () => ({ 'X-TBI-Request': '1', ...(cookie ? { Cookie: cookie } : {}) }) }
  const post = async (path: string, body: unknown) => {
    const res = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) throw new ApiError(res.status, await res.text())
    const c = (res.headers.get('set-cookie') ?? '').split(';')[0]
    if (c) cookie = c
    return res.json()
  }
  return {
    api: new TbiApi(t), mail: new JmapClient(t), cookie: () => cookie,
    login: (email: string, password: string) => post('/api/auth/login', { email, password }),
    verify: (challenge: string, code: string) => post('/api/auth/login/verify', { challenge, code }),
  }
}

// ------------------------------------------------------------ IMAP / SMTP

/** A line-based conversation over TLS (or plain TCP, upgraded with STARTTLS). */
function wire(port: number, implicitTls: boolean) {
  let sock: net.Socket = implicitTls
    ? tls.connect({ host: CONNECT_HOST, port, servername: MAIL_HOST, rejectUnauthorized: !INSECURE })
    : net.connect(port, CONNECT_HOST)
  let buf = ''
  let waiter: (() => void) | undefined
  const attach = (s: net.Socket) => s.on('data', (d) => { buf += d.toString(); waiter?.() })
  attach(sock)
  sock.setTimeout(20000, () => sock.destroy(new Error('timeout')))
  const until = (re: RegExp) => new Promise<string>((resolve, reject) => {
    const tryIt = () => {
      const m = buf.match(re)
      if (m) { const out = buf.slice(0, m.index! + m[0].length); buf = buf.slice(m.index! + m[0].length); waiter = undefined; resolve(out) }
    }
    waiter = tryIt
    sock.once('error', reject)
    tryIt()
  })
  return {
    until,
    send: (line: string) => sock.write(line + '\r\n'),
    async starttls() {
      const t = tls.connect({ socket: sock, servername: MAIL_HOST, rejectUnauthorized: !INSECURE })
      await new Promise((r) => t.once('secureConnect', r))
      sock = t
      attach(t)
    },
    cert: () => (sock as tls.TLSSocket).getPeerCertificate?.(),
    close: () => sock.end(),
  }
}

async function imapSearch(user: string, password: string, marker: string): Promise<{ login: boolean; found: boolean }> {
  const c = wire(Number(env('IMAP_PORT', '993')), true)
  await c.until(/\* OK.*\r\n/)
  c.send(`a1 LOGIN "${user}" "${password}"`)
  const login = await c.until(/a1 (OK|NO|BAD).*\r\n/)
  if (!/a1 OK/.test(login)) { c.close(); return { login: false, found: false } }
  c.send('a2 SELECT INBOX'); await c.until(/a2 (OK|NO|BAD).*\r\n/)
  c.send(`a3 SEARCH SUBJECT "${marker}"`)
  const r = await c.until(/a3 (OK|NO|BAD).*\r\n/)
  c.send('a4 LOGOUT'); c.close()
  return { login: true, found: /\* SEARCH \d+/.test(r) }
}

async function submit(from: string, password: string, to: string, subject: string) {
  const c = wire(Number(env('SUBMISSION_PORT', '587')), false)
  await c.until(/^220 .*\r\n/m)
  c.send('EHLO smoke.test'); const ehlo = await c.until(/^250 .*\r\n/m)
  if (!/STARTTLS/i.test(ehlo)) throw new Error('no STARTTLS on submission port')
  c.send('STARTTLS'); await c.until(/^220 .*\r\n/m)
  await c.starttls()
  c.send('EHLO smoke.test'); await c.until(/^250 .*\r\n/m)
  c.send('AUTH PLAIN ' + Buffer.from(`\0${from}\0${password}`).toString('base64'))
  const auth = await c.until(/^\d{3} .*\r\n/m)
  if (!auth.startsWith('235')) throw new Error('AUTH failed: ' + auth.trim())
  c.send(`MAIL FROM:<${from}>`); await c.until(/^250 .*\r\n/m)
  c.send(`RCPT TO:<${to}>`); await c.until(/^250 .*\r\n/m)
  c.send('DATA'); await c.until(/^354 .*\r\n/m)
  c.send(`From: <${from}>\r\nTo: <${to}>\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\nMessage-ID: <${stamp}.${Math.random().toString(36).slice(2)}@smoke.test>\r\n\r\nSent over SMTP submission.\r\n.`)
  const done = await c.until(/^\d{3} .*\r\n/m)
  c.send('QUIT'); c.close()
  return done.startsWith('250')
}

async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 30000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await new Promise((r) => setTimeout(r, 1000))
  }
  return undefined
}

// ------------------------------------------------------------------ main

let turnOff: (() => Promise<void>) | undefined
let admin: ReturnType<typeof session> | undefined
const created: string[] = []

async function main() {
  // ---- web entry points
  const redirect = await fetch(HTTP + '/', { redirect: 'manual' })
  check('HTTP redirects to HTTPS', redirect.status === 301 && (redirect.headers.get('location') ?? '').startsWith('https://'), `${redirect.status} ${redirect.headers.get('location')}`)
  const auto = await fetch(`${HTTP}/mail/config-v1.1.xml?emailaddress=x@${DOMAIN}`)
  const autoBody = await auto.text()
  check('Thunderbird autoconfig answers', auto.status === 200 && autoBody.includes('imap'), `HTTP ${auto.status}`)
  const trick = await fetch(`${HTTP}/mail/config-v1.1.xml/../../jmap/session`, { redirect: 'manual' })
  check('autoconfig path cannot reach other Stalwart endpoints', trick.status !== 200 || !(await trick.text()).includes('apiUrl'), `HTTP ${trick.status}`)
  const home = await fetch(BASE + '/')
  const csp = home.headers.get('content-security-policy') ?? ''
  check('HTTPS serves the web app with security headers', home.status === 200 && !!home.headers.get('strict-transport-security') && csp.includes("frame-ancestors 'none'"))
  for (const p of ['/.well-known/jmap', '/jmap/session', '/api/jmap/session']) {
    const r = await fetch(BASE + p, { headers: { Authorization: 'Basic ' + Buffer.from(`${ADMIN}:${ADMIN_PW}`).toString('base64') } })
    const body = await r.text()
    check(`${p} does not expose Stalwart`, !body.includes('"apiUrl"'), `HTTP ${r.status}`)
  }

  // ---- sign in (with two-step sign-in)
  admin = session()
  let r = await admin.login(ADMIN, ADMIN_PW)
  if (r.twoFactorRequired) {
    r = await admin.verify(r.challenge, process.env.ADMIN_CODE ?? totp(env('ADMIN_TOTP_SECRET')))
  }
  check('admin signs in', r.user?.isAdmin === true)
  if (r.user.twoFactorRequired) {
    const { secret } = await admin.api.twoFactorSetup(ADMIN_PW)
    const { recoveryCodes } = await admin.api.twoFactorEnable(totp(secret))
    turnOff = async () => { await admin!.api.twoFactorDisable(ADMIN_PW, recoveryCodes[0]) }
    check('two-step sign-in turned on for the test', true)
  }
  check('admin console opens', (await status(admin.api.users())) === 200)

  // ---- two throwaway accounts
  const a = `smoke-a-${stamp}@${DOMAIN}`, b = `smoke-b-${stamp}@${DOMAIN}`, pw = `Smoke-Pass-${stamp}-x`
  for (const e of [a, b]) {
    await admin.api.createUser({ email: e, displayName: 'Smoke test', password: pw, aliases: [] })
    created.push(e)
  }
  const sa = session(), sb = session()
  await sa.login(a, pw)
  await sb.login(b, pw)

  // ---- web send -> web and IMAP receive
  const marker = `smoke-${stamp}`
  const sent = await sa.mail.send({ from: { name: 'Smoke A', email: a }, to: [{ email: b }], subject: `${marker} web`, text: 'Sent from the web app.' })
  check('web send accepted', sent.failed.length === 0, JSON.stringify(sent))
  const inbox = await sb.mail.mailboxByRole('inbox')
  const got = await waitFor(async () => (await sb.mail.query({ mailboxId: inbox!.id, text: `${marker} web` })).emails[0])
  check('message arrives in the web app', !!got)
  const imap = await imapSearch(b, pw, `${marker} web`)
  check('IMAP over TLS: sign in and find the message', imap.login && imap.found, JSON.stringify(imap))
  check('IMAP refuses a wrong password', !(await imapSearch(b, pw + 'x', marker)).login)

  // ---- SMTP submission (STARTTLS) -> web receive
  const ok = await submit(b, pw, a, `${marker} smtp`)
  check('SMTP submission on 587 with STARTTLS', ok)
  const inboxA = await sa.mail.mailboxByRole('inbox')
  check('submitted message arrives', !!(await waitFor(async () => (await sa.mail.query({ mailboxId: inboxA!.id, text: `${marker} smtp` })).emails[0])))

  const s465 = wire(Number(env('SMTPS_PORT', '465')), true)
  const banner = await s465.until(/^220 .*\r\n/m)
  const cert = s465.cert()
  s465.close()
  check('SMTPS on 465 presents the mail certificate', banner.startsWith('220') && JSON.stringify(cert?.subjectaltname ?? '').includes(MAIL_HOST), String(cert?.subjectaltname))

  // ---- not an open relay
  const relay = await smtpRelayAttempt(Number(env('SMTP_PORT', '25')), false)
  check('port 25 refuses to relay for strangers', relay.startsWith('5') || relay.startsWith('4'), relay.trim())
  const noAuth = await smtpRelayAttempt(Number(env('SUBMISSION_PORT', '587')), true)
  check('port 587 refuses to send without sign-in', noAuth.startsWith('5') || noAuth.startsWith('4'), noAuth.trim())
}

/** Tries to send to an outside address without signing in; returns the first refusal (or "250"). */
async function smtpRelayAttempt(port: number, starttls: boolean): Promise<string> {
  const c = wire(port, false)
  await c.until(/^220 .*\r\n/m)
  c.send('EHLO relay-check.example.org'); await c.until(/^250 .*\r\n/m)
  if (starttls) {
    c.send('STARTTLS'); await c.until(/^220 .*\r\n/m)
    await c.starttls()
    c.send('EHLO relay-check.example.org'); await c.until(/^250 .*\r\n/m)
  }
  c.send('MAIL FROM:<someone@example.org>')
  const from = await c.until(/^\d{3} .*\r\n/m)
  if (!from.startsWith('250')) { c.close(); return from }
  c.send(`RCPT TO:<${env('RELAY_TEST_RCPT', 'relay-check@example.com')}>`)
  const rcpt = await c.until(/^\d{3} .*\r\n/m)
  c.send('QUIT'); c.close()
  return rcpt
}

main()
  .catch((e) => { console.error('ERROR', e); failures++ })
  .finally(async () => {
    try {
      for (const u of admin ? (await admin.api.users()).filter((u) => created.includes(u.email)) : []) await admin!.api.deleteUser(u.id)
      check('test accounts deleted', true)
    } catch (e) {
      check('test accounts deleted', false, String(e))
    }
    if (turnOff) await turnOff().catch((e) => check('two-step sign-in turned off again', false, String(e)))
    console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
    process.exitCode = failures ? 1 : 0
  })
