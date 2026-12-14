import type { Email, EmailAddress } from './types'

export function displayName(a?: EmailAddress | null): string {
  if (!a) return '(unknown)'
  return a.name?.trim() || a.email
}

export function formatAddressList(list?: EmailAddress[] | null): string {
  return (list ?? []).map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ')
}

/** Parses "Ann <ann@x.com>, bob@y.com" into addresses; invalid entries are returned separately. */
export function parseAddressList(input: string): { valid: EmailAddress[]; invalid: string[] } {
  const valid: EmailAddress[] = []
  const invalid: string[] = []
  for (const raw of input.split(/[,;\n]/)) {
    const part = raw.trim()
    if (!part) continue
    const m = part.match(/^(?:"?([^"<]*?)"?\s*)?<([^>]+)>$/)
    const email = (m ? m[2] : part).trim().toLowerCase()
    const name = m?.[1]?.trim() || null
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) valid.push({ name, email })
    else invalid.push(part)
  }
  return { valid, invalid }
}

export function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase()
}

/** Short, Gmail-style timestamp: time today, "Mar 4" this year, "2024-03-04" otherwise. */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return d.toLocaleDateString()
}

export function textOf(e: Email): string {
  const part = e.textBody?.[0]
  if (part?.partId && e.bodyValues[part.partId]) return e.bodyValues[part.partId].value
  const html = e.htmlBody?.[0]
  if (html?.partId && e.bodyValues[html.partId]) {
    return e.bodyValues[html.partId].value.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+\n/g, '\n')
  }
  return e.preview
}

export function htmlOf(e: Email): string | null {
  const part = e.htmlBody?.find((p) => p.type === 'text/html')
  return part?.partId && e.bodyValues[part.partId] ? e.bodyValues[part.partId].value : null
}

export interface SecurityAssessment {
  external: boolean
  spoofsInternalName: boolean
  authFailed: boolean
  spam: boolean
}

/**
 * Client-side phishing signals shown as banners in the reader. The server-side
 * spam filter does the real work; these make risky mail obvious to the reader.
 */
export function assess(e: Email, companyDomains: string[], companyNames: string[] = []): SecurityAssessment {
  const from = e.from?.[0]
  const fromDomain = from ? domainOf(from.email) : ''
  const external = !!from && !companyDomains.includes(fromDomain)
  // Compare letters only, so "The Brilliant-Ideas IT" still matches "thebrilliantideas".
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const name = squash(from?.name ?? '')
  const marks = [
    ...companyNames.map(squash),
    ...companyDomains.map((d) => squash(d.split('.')[0])), // "nepaler" from nepaler.com
  ].filter((m) => m.length >= 5)
  const spoofsInternalName = external && !!name && marks.some((m) => name.includes(m))
  const ar = (e['header:Authentication-Results:asText'] ?? '').toLowerCase()
  const authFailed = /dmarc=(fail|permerror)/.test(ar) || (/spf=fail/.test(ar) && /dkim=(fail|none)/.test(ar))
  const spam = /^yes/i.test(e['header:X-Spam-Status:asText'] ?? '')
  return { external, spoofsInternalName, authFailed, spam }
}

export function replySubject(subject: string | null, prefix: 'Re' | 'Fwd'): string {
  const s = subject ?? ''
  return new RegExp(`^${prefix}:`, 'i').test(s) ? s : `${prefix}: ${s}`
}

/** The original, quoted below a reply. Nothing when it had no text: an empty quote is just a stray bar. */
export function quote(e: Email): string {
  const body = textOf(e).replace(/\s+$/, '')
  if (!body.trim()) return ''
  const who = formatAddressList(e.from)
  const when = new Date(e.sentAt ?? e.receivedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  return `\n\nOn ${when}, ${who} wrote:\n` + body.split('\n').map((l) => `> ${l}`).join('\n')
}

/** A message's time in a thread: "9:51 AM" today, "Dec 11, 4:09 PM" this year, "Dec 11, 2025" before. */
export function messageDate(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}

/** A preview without the quoted original: what the reply itself says. */
export function previewWithoutQuote(preview: string): string {
  const cut = preview.search(/\bOn\s[^]{1,160}?\swrote:|-{5,}\s*Forwarded message/)
  return (cut < 0 ? preview : preview.slice(0, cut)).trim()
}
