/**
 * Fills the dev stack with demo people and mail (run after scripts/dev-up.sh):
 *   ADMIN_PASSWORD=<printed by provision> npx tsx tests/seed.ts
 */
import net from 'node:net'
import { JmapClient, TbiApi, type Me, type Transport } from '../packages/jmap/src/index'
import { totp } from './totp'

const BASE = process.env.BASE_URL ?? 'http://localhost:5199'
const ADMIN = process.env.ADMIN_EMAIL ?? 'boss@tbi.test'
const PW = 'Demo-Password-2026'

function client() {
  let cookie = ''
  const t: Transport = { baseUrl: BASE, headers: () => ({ 'X-TBI-Request': '1', ...(cookie ? { Cookie: cookie } : {}) }) }
  return {
    api: new TbiApi(t), mail: new JmapClient(t),
    async login(email: string, password: string) {
      const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
      if (!r.ok) throw new Error(`login ${email}: ${r.status}`)
      cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]
      return (await r.json()) as { user?: Me; twoFactorRequired?: boolean }
    },
  }
}

/** Unauthenticated inbound SMTP, as an outside sender would deliver. */
function smtp(from: string, to: string, data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = net.connect(2525, '127.0.0.1')
    const steps = ['EHLO outside.example', `MAIL FROM:<${from}>`, `RCPT TO:<${to}>`, 'DATA', data.replace(/\n/g, '\r\n') + '\r\n.', 'QUIT']
    let i = 0
    s.on('data', (b) => {
      const line = b.toString()
      if (/^[45]\d\d/m.test(line)) { s.destroy(); return reject(new Error(line.trim())) }
      if (i < steps.length) s.write(steps[i++] + '\r\n')
      else s.end()
    })
    s.on('close', () => resolve())
    s.on('error', reject)
  })
}

async function main() {
  const admin = client()
  const adminPw = process.env.ADMIN_PASSWORD ?? ''
  const signed = await admin.login(ADMIN, adminPw)
  if (signed.twoFactorRequired) throw new Error(`${ADMIN} uses two-step sign-in: seed a fresh stack, or turn it off first`)
  // The admin console needs two-step sign-in (ADMIN_REQUIRE_2FA): turn it on
  // for the seeding session and off again at the end.
  let recovery: string[] | undefined
  if (signed.user?.twoFactorRequired) {
    const { secret } = await admin.api.twoFactorSetup(adminPw)
    recovery = (await admin.api.twoFactorEnable(totp(secret))).recoveryCodes
  }
  try {
    await seed(admin)
  } finally {
    if (recovery) await admin.api.twoFactorDisable(adminPw, recovery[0])
  }
  console.log('Seeded.')
}

async function seed(admin: ReturnType<typeof client>) {
  await admin.api.updateUser((await admin.api.users()).find((u) => u.email === ADMIN)!.id, { displayName: 'Allen Shrestha' })
  const domains = (await admin.api.domains()).map((d) => d.name)
  if (!domains.includes('nepaler.test')) await admin.api.addDomain('nepaler.test')
  if (!domains.includes('nepedu.test')) await admin.api.addDomain('nepedu.test')
  const existing = new Set((await admin.api.users()).map((u) => u.email))
  const people = [
    ['priya@tbi.test', 'Priya Karki', ['priya@nepaler.test']],
    ['ram@tbi.test', 'Ram Thapa', []],
    ['sita@nepedu.test', 'Sita Gurung', []],
  ] as const
  for (const [email, name, aliases] of people) {
    if (!existing.has(email)) await admin.api.createUser({ email, displayName: name, password: PW, aliases: [...aliases] })
  }
  if (!(await admin.api.groups()).some((g) => g.email === 'info@nepaler.test')) {
    await admin.api.createGroup({ email: 'info@nepaler.test', title: 'Nepaler enquiries', members: [ADMIN, 'priya@tbi.test'] })
  }

  const send = async (from: string, subject: string, text: string, fromAlias?: string) => {
    const c = client()
    await c.login(from, PW)
    await c.mail.send({ from: { email: fromAlias ?? from }, to: [{ email: ADMIN }], subject, text })
  }
  await send('ram@tbi.test', 'Server invoice for December', 'Hi Allen,\n\nThe VPS invoice for December is attached in the shared drive. Total is NPR 6,400.\n\nRam')
  await send('sita@nepedu.test', 'NepEdu: term results upload', 'Namaste,\n\nThe term results are ready to upload to the portal. Can we schedule it for Friday?\n\nSita')
  await send('priya@tbi.test', 'Nepaler launch checklist', 'Allen,\n\nI moved the launch to next Tuesday. Remaining items:\n- final copy review\n- payment gateway test\n- DNS switch\n\nPriya', 'priya@nepaler.test')

  // An outside, phishing-style HTML message with a remote tracking pixel.
  await smtp('alerts@micros0ft-security.example', ADMIN, `From: "The Brilliant Ideas IT" <alerts@micros0ft-security.example>
To: ${ADMIN}
Subject: Action required: verify your mailbox
Content-Type: text/html; charset=utf-8

<html><body><p>Dear user,</p><p>Your mailbox will be <b>suspended</b> today. <a href="http://micros0ft-security.example/login">Verify now</a>.</p><img src="http://tracker.example/pixel.gif?u=allen" width="1" height="1"></body></html>`)
  await smtp('newsletter@designweekly.example', ADMIN, `From: Design Weekly <newsletter@designweekly.example>
To: ${ADMIN}
Subject: 12 Himalayan colour palettes for 2027
Content-Type: text/html; charset=utf-8

<html><body style="font-family:Georgia,serif"><h2 style="color:#2e5eaa">Colours of the Himalaya</h2><p>Prayer-flag reds, glacier blues and marigold yellows: this week's palettes.</p><img src="https://images.designweekly.example/hero.jpg" width="560"></body></html>`)
  console.log('seeded')
}

main().catch((e) => { console.error(e); process.exit(1) })
