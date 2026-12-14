// The compose editor (react-native-enriched-html) reads and writes its own small HTML:
// <html> around <p> lines, <br> for an empty line, <b>/<i>/<u>/<s>, <a href>, <ul>/<ol> of
// <li>, and <blockquote> of <p>. These helpers turn plain text into that HTML, and that HTML
// into the two parts of a message, matching what the web app sends (apps/web/src/richtext.ts).

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const unesc = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') {
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(n) ? String.fromCodePoint(n) : m
  }
  return ENTITIES[e.toLowerCase()] ?? m
})

/** Plain text to editor HTML: a <p> per line, <br> for an empty one, `> ` lines in a blockquote. */
export function textToEditorHtml(text: string): string {
  const lines = text.split('\n')
  let out = ''
  for (let i = 0; i < lines.length;) {
    if (lines[i].startsWith('>')) {
      let quoted = ''
      while (i < lines.length && lines[i].startsWith('>')) {
        const line = lines[i++].replace(/^> ?/, '')
        quoted += line ? `<p>${esc(line)}</p>` : '<br>'
      }
      out += `<blockquote>${quoted}</blockquote>`
    } else {
      const line = lines[i++]
      out += line ? `<p>${esc(line)}</p>` : '<br>'
    }
  }
  return `<html>${out}</html>`
}

/** Only web and mail links are kept; anything else (javascript: and the like) is dropped. */
function safeHref(href: string): string | null {
  const h = href.trim()
  return /^(https?:|mailto:)/i.test(h) ? h : null
}

/** What the person typed into the link box, made into a link. */
export function normalizeHref(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return safeHref(s)
  if (/^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(s)) return `mailto:${s}`
  return `https://${s}`
}

const TOKEN = /<\/?([a-z][a-z0-9]*)\b([^>]*)>|([^<]+)/gi
const LINE = /^(p|li|h[1-6])$/

/** The plain-text part: list markers, `> ` quotes and link targets written out, as on the web. */
export function editorHtmlToText(html: string): string {
  const out: string[] = []
  let line: string | null = null // the line being built; null between lines
  let quote = 0
  const lists: { ordered: boolean; n: number }[] = []
  let link: { href: string; text: string } | null = null
  const push = () => { out.push((quote ? '> ' : '') + (line ?? '')); line = null }

  for (const m of html.matchAll(TOKEN)) {
    const [whole, rawTag, attrs, text] = m
    if (text !== undefined) {
      const t = unesc(text).replace(/\n/g, '')
      if (!t || (line === null && !t.trim())) continue
      line = (line ?? '') + t
      if (link) link.text += t
      continue
    }
    const tag = rawTag.toLowerCase()
    const closing = whole.startsWith('</')
    if (tag === 'br') { if (line !== null) push(); else out.push(quote ? '>' : ''); continue }
    if (tag === 'blockquote') { if (line !== null) push(); quote += closing ? -1 : 1; continue }
    if (tag === 'ul' || tag === 'ol') { if (closing) lists.pop(); else lists.push({ ordered: tag === 'ol', n: 0 }); continue }
    if (tag === 'a') {
      if (!closing) link = { href: /href="([^"]*)"/i.exec(attrs)?.[1] ?? '', text: '' }
      else if (link) {
        const href = unesc(link.href)
        if (href && link.text.trim() !== href.replace(/^mailto:/i, '')) line = `${line ?? ''} <${href}>`
        link = null
      }
      continue
    }
    if (LINE.test(tag) || tag === 'codeblock') {
      if (closing) { if (line !== null) push(); continue }
      if (line !== null) push()
      const list = tag === 'li' ? lists[lists.length - 1] : undefined
      line = list ? (list.ordered ? `${++list.n}. ` : '- ') : ''
    }
  }
  if (line !== null) push()
  return out.join('\n').replace(/\s+$/, '')
}

/**
 * The HTML part: the editor's markup as mail clients expect it. Lines become divs (a <p> gets
 * paragraph spacing in most clients), empty lines a <div><br></div>, and quotes get the usual
 * left rule. Unknown tags are dropped, and only web and mail links are kept.
 */
export function editorHtmlForSending(html: string): string {
  let body = ''
  for (const m of html.matchAll(TOKEN)) {
    const [whole, rawTag, attrs, text] = m
    if (text !== undefined) { body += text.replace(/\n/g, ''); continue }
    const tag = rawTag.toLowerCase()
    const closing = whole.startsWith('</')
    switch (tag) {
      case 'p': case 'codeblock': body += closing ? '</div>' : '<div>'; break
      case 'br': body += '<div><br></div>'; break
      case 'b': case 'i': case 'u': case 's': case 'ul': case 'ol': case 'li': body += closing ? `</${tag}>` : `<${tag}>`; break
      case 'blockquote': body += closing ? '</blockquote>' : '<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">'; break
      case 'a': {
        if (closing) { body += '</a>'; break }
        const href = safeHref(unesc(/href="([^"]*)"/i.exec(attrs)?.[1] ?? ''))
        body += href ? `<a href="${esc(href)}">` : '<a>'
        break
      }
      default:
        if (/^h[1-6]$/.test(tag)) body += closing ? `</${tag}>` : `<${tag}>`
    }
  }
  return `<!DOCTYPE html><html><body><div dir="auto">${body}</div></body></html>`
}

/** An HTML signature as plain text, for the editor, which takes it as lines. */
export function htmlToPlain(html: string): string {
  return unesc(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ''))
    .replace(/\n{3,}/g, '\n\n').trim()
}
