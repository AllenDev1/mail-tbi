/**
 * Restore drill: proves that a backup brings back readable mail and working
 * two-step sign-in. See docs/DEPLOYMENT.md, "Disaster recovery".
 *
 *   1. On the live server, before the backup:
 *        BASE_URL=https://mail.example.com ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=... \
 *        STATE_FILE=drill.json npx tsx tests/restore-drill.ts seed
 *      Creates a drill account with two-step sign-in and one message with an
 *      attachment, and writes its details to STATE_FILE (keep that file private).
 *   2. Run scripts/backup.sh, then restore onto a scratch server.
 *   3. Against the restored server:
 *        BASE_URL=https://scratch.example.com STATE_FILE=drill.json npx tsx tests/restore-drill.ts verify
 *   4. Back on the live server: ... npx tsx tests/restore-drill.ts cleanup
 *
 * If the admin uses two-step sign-in, add ADMIN_CODE=<current code from the app> (or
 * ADMIN_TOTP_SECRET); otherwise it is turned on and off again for the run.
 * Optional: INSECURE_TLS=1 (test CA).
 */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { ApiError, JmapClient, TbiApi, type Transport } from '../packages/jmap/src/index'
import { totp } from './totp'

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d
  if (v === undefined) throw new Error(`set ${k}`)
  return v
}
if (process.env.INSECURE_TLS === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const BASE = env('BASE_URL').replace(/\/$/, '')
const STATE = env('STATE_FILE')

interface State { email: string; password: string; totpSecret: string; recovery: string[]; subject: string; token: string; sha256: string }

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
    api: new TbiApi(t), mail: new JmapClient(t), headers: t.headers,
    login: (email: string, password: string) => post('/api/auth/login', { email, password }),
    verify: (challenge: string, code: string) => post('/api/auth/login/verify', { challenge, code }),
  }
}

/** Signs the admin in; turns two-step sign-in on for the run if the console needs it. */
async function adminSession() {
  const s = session()
  const [email, pw] = [env('ADMIN_EMAIL'), env('ADMIN_PASSWORD')]
  let r = await s.login(email, pw)
  if (r.twoFactorRequired) r = await s.verify(r.challenge, process.env.ADMIN_CODE ?? totp(env('ADMIN_TOTP_SECRET')))
  let off = async () => {}
  if (r.user.twoFactorRequired) {
    const { secret } = await s.api.twoFactorSetup(pw)
    const { recoveryCodes } = await s.api.twoFactorEnable(totp(secret))
    off = async () => { await s.api.twoFactorDisable(pw, recoveryCodes[0]) }
  }
  return { s, domain: email.split('@')[1], off }
}

async function seed() {
  const { s: admin, domain, off } = await adminSession()
  try {
    const stamp = Date.now().toString(36)
    const email = `restore-drill-${stamp}@${domain}`
    const password = `Drill-${randomBytes(12).toString('base64url')}`
    await admin.api.createUser({ email, displayName: 'Restore drill', password, aliases: [] })

    const u = session()
    await u.login(email, password)
    const { secret } = await u.api.twoFactorSetup(password)
    const { recoveryCodes } = await u.api.twoFactorEnable(totp(secret))

    const token = randomBytes(16).toString('hex')
    const attachment = randomBytes(256 * 1024) // incompressible: really stored as an R2 object
    const blob = await u.mail.upload(new Blob([attachment]), 'application/octet-stream')
    const subject = `Restore drill ${stamp}`
    await u.mail.send({
      from: { name: 'Restore drill', email }, to: [{ email }], subject, text: `Drill token ${token}`,
      attachments: [{ blobId: blob.blobId, type: 'application/octet-stream', name: 'drill.bin', size: blob.size }],
    })
    const inbox = await u.mail.mailboxByRole('inbox')
    for (let i = 0; i < 30 && !(await u.mail.query({ mailboxId: inbox!.id, text: subject })).emails[0]; i++) {
      await new Promise((r) => setTimeout(r, 1000))
    }
    const state: State = { email, password, totpSecret: secret, recovery: recoveryCodes, subject, token, sha256: createHash('sha256').update(attachment).digest('hex') }
    writeFileSync(STATE, JSON.stringify(state, null, 2))
    console.log(`seeded ${email}; now run scripts/backup.sh`)
  } finally {
    await off()
  }
}

async function verify() {
  const st: State = JSON.parse(readFileSync(STATE, 'utf8'))
  let failures = 0
  const check = (name: string, ok: boolean, extra = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`)
    if (!ok) failures++
  }
  const u = session()
  const r = await u.login(st.email, st.password)
  check('password sign-in asks for the second step', r.twoFactorRequired === true)
  const viaApp = await u.verify(r.challenge, totp(st.totpSecret)).then(() => true, (e) => String(e))
  check('authenticator code accepted (STALWART_SERVICE_SECRET restored)', viaApp === true, viaApp === true ? '' : viaApp)
  if (viaApp !== true) {
    const r2 = await u.login(st.email, st.password)
    const viaRecovery = await u.verify(r2.challenge, st.recovery[0]).then(() => true, (e) => String(e))
    check('recovery code accepted', viaRecovery === true, viaRecovery === true ? '' : viaRecovery)
  }

  const inbox = await u.mail.mailboxByRole('inbox')
  const hit = (await u.mail.query({ mailboxId: inbox!.id, text: st.subject })).emails[0]
  check('message is in the inbox', !!hit)
  if (!hit) return failures
  const [msg] = (await u.mail.thread(hit.threadId)).filter((m) => m.subject === st.subject)
  const text = Object.values(msg?.bodyValues ?? {}).map((v) => v.value).join('\n')
  check('message body is readable (decrypted from R2)', text.includes(st.token))
  const att = msg?.attachments?.[0]
  if (att?.blobId) {
    const url = await u.mail.downloadUrl(att.blobId, att.name ?? 'drill.bin', att.type)
    const res = await fetch(url.startsWith('http') ? url : BASE + url, { headers: u.headers() })
    const got = createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex')
    check('attachment is byte-identical', res.ok && got === st.sha256, `HTTP ${res.status}`)
  } else {
    check('attachment is present', false)
  }
  return failures
}

async function cleanup() {
  const st: State = JSON.parse(readFileSync(STATE, 'utf8'))
  const { s: admin, off } = await adminSession()
  try {
    const user = (await admin.api.users()).find((x) => x.email.toLowerCase() === st.email.toLowerCase())
    if (user) await admin.api.deleteUser(user.id)
    console.log(user ? `deleted ${st.email}` : `${st.email} not found`)
  } finally {
    await off()
  }
}

const mode = process.argv[2]
const run = mode === 'seed' ? seed().then(() => 0) : mode === 'verify' ? verify() : mode === 'cleanup' ? cleanup().then(() => 0) : Promise.reject(new Error('usage: restore-drill.ts seed|verify|cleanup'))
run.then((failures) => {
  if (mode === 'verify') console.log(failures ? `\n${failures} check(s) failed` : '\nrestore verified')
  process.exitCode = failures ? 1 : 0
}, (e) => { console.error(e); process.exitCode = 1 })
