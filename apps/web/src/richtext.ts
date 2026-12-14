// Rich-text helpers for the compose editor (a contentEditable body): conversion to the
// plain-text and HTML parts of the message, safe pasting, and links.
import type { ClipboardEvent } from 'react'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Plain text to editor HTML: one div per line, and `> ` quoted lines become a blockquote. */
export function textToHtml(text: string): string {
  const lines = text.split('\n')
  let out = ''
  for (let i = 0; i < lines.length;) {
    if (lines[i].startsWith('>')) {
      const quoted: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) quoted.push(lines[i++].replace(/^> ?/, ''))
      out += `<blockquote>${textToHtml(quoted.join('\n'))}</blockquote>`
    } else {
      const line = lines[i++]
      out += `<div>${line ? esc(line) : '<br>'}</div>`
    }
  }
  return out
}

/** Only web and mail links survive; anything else (javascript: and the like) is dropped. */
export function safeHref(href: string | null): string | null {
  const h = href?.trim() ?? ''
  return /^(https?:|mailto:)/i.test(h) ? h : null
}

/** What the person typed into the link box, made into an href. */
function normalizeHref(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return safeHref(s)
  if (/^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(s)) return `mailto:${s}`
  return `https://${s}`
}

const DROP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'META', 'LINK', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'TEMPLATE', 'NOSCRIPT', 'IMG'])
const KEEP = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'A', 'UL', 'OL', 'LI', 'BR', 'P', 'DIV', 'BLOCKQUOTE'])
const AS_DIV = /^(H[1-6]|PRE|TABLE|TR|SECTION|ARTICLE|HEADER|FOOTER|ADDRESS)$/

/**
 * Keeps the structure of pasted HTML (bold, lists, links, quotes…) but drops every
 * attribute except safe link targets. Pasted colours and fonts would otherwise come
 * along too, including the light text colour of this dark theme, invisible on white.
 */
export function sanitizeHtml(html: string): string {
  const src = new DOMParser().parseFromString(html, 'text/html').body
  const out = document.createElement('div')
  const copy = (from: Node, to: Node) => {
    for (const n of Array.from(from.childNodes)) {
      if (n.nodeType === Node.TEXT_NODE) { to.appendChild(document.createTextNode(n.textContent ?? '')); continue }
      if (n.nodeType !== Node.ELEMENT_NODE) continue
      const tag = (n as Element).tagName.toUpperCase()
      if (DROP.has(tag)) continue
      if (KEEP.has(tag) || AS_DIV.test(tag)) {
        const el = document.createElement(KEEP.has(tag) ? tag.toLowerCase() : 'div')
        const href = tag === 'A' ? safeHref((n as Element).getAttribute('href')) : null
        if (href) el.setAttribute('href', href)
        copy(n, el)
        to.appendChild(el)
      } else copy(n, to)
    }
  }
  copy(src, out)
  return out.innerHTML
}

const BLOCK = /^(DIV|P|UL|OL|LI|BLOCKQUOTE|H[1-6]|PRE|TABLE|TR)$/
const EDGE = '\u0000' // marks a block edge: becomes a line break unless one is already there

/** The plain-text part: list markers, `> ` quotes, and link targets written out. */
export function htmlToText(root: HTMLElement): string {
  const resolve = (s: string) => {
    let out = ''
    for (const ch of s) {
      if (ch !== EDGE) out += ch
      else if (out && !out.endsWith('\n')) out += '\n'
    }
    return out
  }
  const trimLines = (s: string) => s.replace(/^\n+|\n+$/g, '')
  const walk = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return (n.textContent ?? '').replace(/ /g, ' ')
    if (n.nodeType !== Node.ELEMENT_NODE) return ''
    const el = n as HTMLElement
    if (el.tagName === 'BR') return '\n'
    const inner = Array.from(el.childNodes).map(walk).join('')
    switch (el.tagName) {
      case 'A': {
        const href = el.getAttribute('href') ?? ''
        const label = resolve(inner).trim()
        return href && label !== href.replace(/^mailto:/i, '') ? `${inner} <${href}>` : inner
      }
      case 'LI': {
        const list = el.parentElement
        const n = list?.tagName === 'OL' ? Array.from(list.children).filter((c) => c.tagName === 'LI').indexOf(el) + 1 : 0
        return `${EDGE}${n ? `${n}. ` : '- '}${trimLines(resolve(inner))}${EDGE}`
      }
      case 'BLOCKQUOTE':
        return EDGE + trimLines(resolve(inner)).split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') + EDGE
    }
    return BLOCK.test(el.tagName) ? EDGE + inner + EDGE : inner
  }
  return resolve(walk(root)).replace(/\s+$/, '')
}

/** The HTML part: the editor's markup with quotes styled the way mail clients expect. */
export function htmlForSending(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement
  // Editing in a contentEditable leaves the theme's computed colours behind as inline
  // styles and <font>/<span> wrappers (e.g. after deleting and retyping): they would
  // arrive as odd-coloured text. The editor has no colour tools, so none is meant.
  copy.querySelectorAll('span, font').forEach((el) => el.replaceWith(...Array.from(el.childNodes)))
  copy.querySelectorAll('[style], [color], [face], [class]').forEach((el) => {
    for (const a of ['style', 'color', 'face', 'class']) el.removeAttribute(a)
  })
  copy.querySelectorAll('blockquote').forEach((q) => q.setAttribute('style', 'margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex'))
  return `<!DOCTYPE html><html><body><div dir="auto">${copy.innerHTML}</div></body></html>`
}

export function closest(node: Node | null, tag: string, within: HTMLElement): HTMLElement | null {
  for (let n = node; n && n !== within; n = n.parentNode) if (n.nodeName === tag) return n as HTMLElement
  return null
}

/** Pastes as plain text, or as HTML kept to the tags the editor allows. */
export function pasteClean(e: ClipboardEvent<HTMLElement>) {
  const html = e.clipboardData.getData('text/html')
  const text = e.clipboardData.getData('text/plain')
  if (!html && !text) return // files and images: leave to the browser
  e.preventDefault()
  if (html) document.execCommand('insertHTML', false, sanitizeHtml(html))
  else document.execCommand('insertText', false, text)
}

/** Adds, edits or removes the link at the selection. */
export function editLink(editor: HTMLElement) {
  const sel = document.getSelection()
  if (!sel?.rangeCount || !editor.contains(sel.anchorNode)) { editor.focus(); return }
  const range = sel.getRangeAt(0).cloneRange()
  const current = closest(sel.anchorNode, 'A', editor)
  if (current) range.selectNodeContents(current)
  const selected = range.toString()
  const input = prompt(current ? 'Link to (leave empty to remove the link)' : 'Link to (web address or email)', current?.getAttribute('href') ?? '')
  editor.focus()
  sel.removeAllRanges()
  sel.addRange(range)
  if (input === null) return
  if (!input.trim()) { if (current) document.execCommand('unlink'); return }
  const href = normalizeHref(input)
  if (!href) return
  if (selected) document.execCommand('createLink', false, href)
  else document.execCommand('insertHTML', false, `<a href="${esc(href)}">${esc(input.trim())}</a>&nbsp;`)
}
