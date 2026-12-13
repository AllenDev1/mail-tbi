import {
  formatAddressList, quote, replySubject, type Email, type EmailBodyPart, type Me,
} from '@tbi/jmap'

/** What the composer starts with: a new message, a reply or a forward. */
export interface ComposeInit {
  to?: string
  cc?: string
  subject?: string
  text?: string
  from?: string
  inReplyTo?: string[] | null
  references?: string[] | null
  attachments?: OutgoingAttachment[]
  /** Heading for the compose screen. */
  title?: string
}

export interface OutgoingAttachment {
  blobId: string
  type: string
  name: string
  size: number
}

/** Reply from whichever of my addresses the message was sent to (matters with several domains). */
function pickFrom(e: Email, me: Me): string | undefined {
  const mine = new Set(me.addresses.map((a) => a.toLowerCase()))
  return [...(e.to ?? []), ...(e.cc ?? [])].find((a) => mine.has(a.email.toLowerCase()))?.email
}

export function replyTo(e: Email, me: Me, all: boolean): ComposeInit {
  const mine = new Set(me.addresses.map((a) => a.toLowerCase()))
  const to = e.replyTo?.length ? e.replyTo : e.from ?? []
  const cc = all
    ? [...(e.to ?? []), ...(e.cc ?? [])].filter((a) => !mine.has(a.email.toLowerCase()) && !to.some((t) => t.email === a.email))
    : []
  return {
    title: all ? 'Reply all' : 'Reply',
    to: formatAddressList(to),
    cc: formatAddressList(cc),
    subject: replySubject(e.subject, 'Re'),
    text: quote(e),
    inReplyTo: e.messageId,
    references: [...(e.references ?? []), ...(e.messageId ?? [])],
    from: pickFrom(e, me),
  }
}

export function forward(e: Email, me: Me): ComposeInit {
  return {
    title: 'Forward',
    subject: replySubject(e.subject, 'Fwd'),
    text: `\n\n---------- Forwarded message ----------\nFrom: ${formatAddressList(e.from)}\nDate: ${new Date(e.receivedAt).toLocaleString()}\nSubject: ${e.subject ?? ''}\nTo: ${formatAddressList(e.to)}\n\n${bodyText(e)}`,
    attachments: visibleAttachments(e).map((a) => ({ blobId: a.blobId!, type: a.type, name: a.name ?? 'attachment', size: a.size })),
    from: pickFrom(e, me),
  }
}

/** Can "Reply all" reach anyone that "Reply" does not? */
export function hasOthers(e: Email, me: Me): boolean {
  const mine = new Set(me.addresses.map((a) => a.toLowerCase()))
  const from = (e.replyTo?.length ? e.replyTo : e.from ?? []).map((a) => a.email.toLowerCase())
  return [...(e.to ?? []), ...(e.cc ?? [])].some((a) => !mine.has(a.email.toLowerCase()) && !from.includes(a.email.toLowerCase()))
}

/** Real attachments: skips images embedded in the HTML body. */
export function visibleAttachments(e: Email): EmailBodyPart[] {
  return e.attachments.filter((a) => a.blobId && (!a.cid || a.disposition === 'attachment'))
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', bull: '•' }

/**
 * Readable plain text from an HTML body. Mobile never loads remote content, so
 * HTML-only mail is shown as text: block elements become line breaks, list items
 * bullets, and links keep their address next to the text so it can be checked.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script|title)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, '').trim()
      if (!/^https?:/i.test(href) || !label || label === href || href.replace(/^https?:\/\//, '').startsWith(label.replace(/^https?:\/\//, ''))) return label || href
      return `${label} (${href})`
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|tr|h[1-6]|ul|ol|table|blockquote|section|article|header|footer)>/gi, '\n\n')
    .replace(/<(td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code: string) => {
      if (code[0] === '#') {
        const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
        return Number.isFinite(n) ? String.fromCodePoint(n) : m
      }
      return ENTITIES[code.toLowerCase()] ?? m
    })
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n[ \t ]+/g, '\n')
    .replace(/[ \t ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The message as plain text: the text part when there is one, else the HTML converted. */
export function bodyText(e: Email): string {
  const part = e.textBody?.find((p) => p.type === 'text/plain') ?? e.textBody?.[0]
  if (part?.partId && e.bodyValues[part.partId] && part.type !== 'text/html') return e.bodyValues[part.partId].value.trim()
  const html = e.htmlBody?.find((p) => p.type === 'text/html')
  if (html?.partId && e.bodyValues[html.partId]) return htmlToText(e.bodyValues[html.partId].value)
  return e.preview
}

/** Splits off a trailing quote ("On … wrote:" and the "> " lines after it) to show on request. */
export function splitQuote(text: string): { main: string; quoted: string } {
  const lines = text.split('\n')
  let i = lines.length
  while (i > 0 && (lines[i - 1].startsWith('>') || !lines[i - 1].trim())) i--
  if (i === lines.length || !lines.slice(i).some((l) => l.startsWith('>'))) return { main: text, quoted: '' }
  if (i > 0 && /^(On .+wrote:|-{3,} ?Original Message ?-{3,})\s*$/i.test(lines[i - 1].trim())) i--
  const main = lines.slice(0, i).join('\n').trimEnd()
  if (!main) return { main: text, quoted: '' }
  return { main, quoted: lines.slice(i).join('\n').trim() }
}

export function fmtSize(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** "Maya Shrestha" -> "MS", "ana@x.com" -> "A". */
export function initials(name: string): string {
  const words = name.replace(/[<>"]/g, '').split(/[\s@.]+/).filter(Boolean)
  if (name.includes('@') && !name.includes(' ')) return (words[0]?.[0] ?? '?').toUpperCase()
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase() || '?'
}
