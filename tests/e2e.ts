/**
 * End-to-end smoke test against the dev stack (scripts/dev-up.sh + npm run dev:web).
 * Drives the real shared client (@tbi/jmap) through Vite -> Go API -> Stalwart,
 * exactly like the browser does, and checks the privacy/security guarantees.
 *
 *   ADMIN_PASSWORD=<printed by provision> npx tsx tests/e2e.ts
 */
import { execSync } from 'node:child_process'
import { ApiError, JmapClient, TbiApi, type Transport } from '../packages/jmap/src/index'

const BASE = process.env.BASE_URL ?? 'http://localhost:5199'
const ADMIN = process.env.ADMIN_EMAIL ?? 'boss@tbi.test'
const ADMIN_PW = process.env.ADMIN_PASSWORD ?? ''
const stamp = Date.now().toString(36)
const DOMAIN2 = 'nepaler.test'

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
      const res = await fetch(BASE + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      })
      if (!res.ok) throw new ApiError(res.status, await res.text())
      cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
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

async function main() {
  if (!ADMIN_PW) throw new Error('set ADMIN_PASSWORD (printed by `api provision`)')

  // ---- sign-in rules
  const bad = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ADMIN, password: 'wrong-password' }) })
  check('wrong password is rejected', bad.status === 401)
  const svc = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'mailapi@tbi.test%x', password: 'x' }) })
  check('impersonation syntax in login is refused', svc.status === 401)

  const admin = session()
  const me = (await admin.login(ADMIN, ADMIN_PW)).user
  check('admin signs in', me.isAdmin === true, JSON.stringify(me))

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

  // ---- encryption at rest: the stored blobs must not contain plaintext
  await new Promise((r) => setTimeout(r, 3000))
  const hits = execSync(
    `docker compose -f deploy/docker-compose.dev.yml --env-file deploy/.env.dev exec -T blobcrypt sh -c "grep -rl 'confidential-marker-${stamp}' /encrypted | wc -l; find /encrypted -type f | wc -l"`,
    { encoding: 'utf8' },
  ).trim().split(/\s+/)
  check('blob store holds files', Number(hits[1]) > 0, `${hits[1]} files`)
  check('no plaintext in encrypted blob store', hits[0] === '0', `${hits[0]} files contain the marker`)

  // ---- admin actions revoke sessions
  await admin.api.updateUser(aliceRow!.id, { password: 'Another-Pass-' + stamp })
  const after = await fetch(BASE + '/api/jmap/session', { headers: { Cookie: a.cookie() } })
  check('password reset ends existing sessions', after.status === 401, `HTTP ${after.status}`)
  const self = users.find((u) => u.email === ADMIN)!
  const selfDel = await fetch(BASE + `/api/admin/users/${self.id}`, { method: 'DELETE', headers: { Cookie: admin.cookie(), 'X-TBI-Request': '1' } })
  check('admin cannot delete own account', selfDel.status === 400)

  const nonAdmin = await fetch(BASE + '/api/admin/users', { headers: { Cookie: b.cookie() } })
  check('non-admin is refused the admin API', nonAdmin.status === 403)

  // cleanup
  for (const u of (await admin.api.users()).filter((u) => u.email.includes(stamp))) await admin.api.deleteUser(u.id)
  for (const g of (await admin.api.groups()).filter((g) => g.email.includes(stamp))) await admin.api.deleteGroup(g.id)
  const audit = await admin.api.audit()
  check('audit log records admin actions', audit.some((e) => e.action === 'user.delete' && e.target === bob))

  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
  process.exit(failures ? 1 : 0)
}

main().catch((e) => {
  console.error('ERROR', e)
  process.exit(1)
})
