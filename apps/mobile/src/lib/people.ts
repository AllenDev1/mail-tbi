import type { EmailAddress, Me } from '@tbi/jmap'
import { mail } from './api'

/** Someone from recent mail, to suggest as a recipient. */
export type Person = { name: string | null; email: string; score: number }

let cache: { login: string; people: Person[] } | null = null

/**
 * People from the latest messages, the ones you write to first: someone you sent to counts
 * more than someone who wrote to you, and recent mail counts more than old. There is no
 * address book on the server, so this is the next best thing. Junk is left out.
 */
export async function loadPeople(me: Me): Promise<Person[]> {
  const [{ emails }, junk] = await Promise.all([mail.query({ limit: 200 }), mail.mailboxByRole('junk').catch(() => undefined)])
  const mine = new Set(me.addresses.map((a) => a.toLowerCase()))
  const byEmail = new Map<string, Person>()
  const add = (a: EmailAddress, weight: number) => {
    const email = a.email.toLowerCase()
    if (mine.has(email) || /^(no-?reply|mailer-daemon|postmaster)@/.test(email)) return
    const p = byEmail.get(email) ?? { name: null, email, score: 0 }
    p.score += weight
    if (!p.name && a.name?.trim() && a.name.trim().toLowerCase() !== email) p.name = a.name.trim()
    byEmail.set(email, p)
  }
  emails.forEach((e, i) => {
    if (junk && e.mailboxIds[junk.id]) return
    const recency = 1 + (emails.length - i) / emails.length
    const sentByMe = e.from?.some((a) => mine.has(a.email.toLowerCase()))
    if (sentByMe) e.to?.forEach((a) => add(a, 3 * recency))
    else e.from?.forEach((a) => add(a, recency))
  })
  const people = [...byEmail.values()].sort((a, b) => b.score - a.score)
  cache = { login: me.login, people }
  return people
}

/** The last list loaded for this account, so suggestions show at once while a fresh one loads. */
export function cachedPeople(me: Me): Person[] {
  return cache?.login === me.login ? cache.people : []
}

/** Best matches first: a name or address that starts with the text, then one that contains it. */
export function matchPeople(people: Person[], text: string, exclude: Set<string>, limit = 5): Person[] {
  const q = text.trim().toLowerCase()
  const out: { p: Person; rank: number }[] = []
  for (const p of people) {
    if (exclude.has(p.email)) continue
    if (!q) { out.push({ p, rank: 0 }); continue }
    const name = p.name?.toLowerCase() ?? ''
    const starts = p.email.startsWith(q) || name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q))
    if (starts) out.push({ p, rank: 0 })
    else if (p.email.includes(q) || name.includes(q)) out.push({ p, rank: 1 })
  }
  return out.sort((a, b) => a.rank - b.rank || b.p.score - a.p.score).slice(0, limit).map((x) => x.p)
}
