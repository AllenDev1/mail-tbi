import { useEffect, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import { useTheme } from '../theme'

/**
 * Renders untrusted email HTML safely:
 * - DOMPurify strips scripts, event handlers, forms and other active content;
 * - the result goes into a sandboxed iframe that may not run scripts;
 * - remote images and CSS backgrounds are blocked until the reader allows them
 *   (they reveal when and where mail is opened: tracking pixels), both by
 *   rewriting and by a Content-Security-Policy inside the frame;
 * - links open in a new tab without a referrer.
 *
 * Plain mail (text, bold, lists, links, quotes and no colours of its own, like
 * mail written in this app or most personal mail) takes the page's theme. Mail
 * with its own colours or layout was designed for white paper and keeps a light
 * sheet in dark mode.
 */
export function HtmlFrame({ html, allowRemote, cidUrls, onBlocked }: {
  html: string
  allowRemote: boolean
  cidUrls: Record<string, string>
  onBlocked: (blocked: boolean) => void
}) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(120)
  const { dark } = useTheme()

  const { doc, blocked, plain } = useMemo(
    () => sanitize(html, allowRemote, cidUrls, themePalette()),
    // dark: the palette is read from the page's CSS, which changes with the theme.
    [html, allowRemote, cidUrls, dark],
  )
  useEffect(() => onBlocked(blocked), [blocked, onBlocked])

  useEffect(() => {
    const frame = ref.current
    if (!frame) return
    let ro: ResizeObserver | undefined
    const fit = () => {
      const body = frame.contentDocument?.body
      if (body) setHeight(Math.max(24, body.scrollHeight + 4))
    }
    const onLoad = () => {
      fit()
      const body = frame.contentDocument?.body
      if (body) {
        ro = new ResizeObserver(fit)
        ro.observe(body)
      }
    }
    frame.addEventListener('load', onLoad)
    return () => {
      frame.removeEventListener('load', onLoad)
      ro?.disconnect()
    }
  }, [doc])

  // The sheet keeps styled email (written for white paper) on white in dark mode.
  return (
    <div className={plain ? 'html-frame-plain' : 'html-frame-sheet'}>
      <iframe
        ref={ref}
        className="html-frame"
        title="Message"
        // No allow-scripts: same-origin is needed only so the frame can be sized.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        style={{ height }}
      />
    </div>
  )
}

// Embedded content that never leaves the server: inline (cid:) parts are
// rewritten to same-origin download URLs, data: URIs are self-contained.
const LOCAL_SRC = /^data:/i
// Links may only use these schemes (javascript:, vbscript:, file: and the like go).
const LINK_OK = /^(https?:|mailto:|tel:|#)/i
const CSS_URL = /url\(\s*(['"]?)([^)]*?)\1\s*\)/gi
const CSS_REMOTE_HINT = /url\s*\(|image-set|@import|\\/i

/**
 * The Content-Security-Policy put in the frame's document. It is the real
 * guarantee: whatever trick slips past the rewriting below (CSS escapes,
 * srcset, unusual URL forms), the browser itself refuses to fetch anything but
 * this server's inline images, data: URIs and, once allowed, https images.
 */
function frameCsp(allowRemote: boolean) {
  const img = `'self' data: blob:${allowRemote ? ' https:' : ''}`
  return `default-src 'none'; img-src ${img}; media-src ${img}; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'`
}

interface Palette { ink: string; muted: string; link: string; line: string }

function themePalette(): Palette {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return { ink: v('--ink', '#1d2238'), muted: v('--muted', '#5f6374'), link: v('--link', '#b8472f'), line: v('--line', '#e6ddd3') }
}

// Markup that carries no design of its own: it can be shown in the page's colours.
const PLAIN_TAGS = new Set([
  'HTML', 'HEAD', 'BODY', 'TITLE', 'DIV', 'P', 'BR', 'WBR', 'HR', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL',
  'A', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'SMALL', 'SUB', 'SUP',
])
const COLOUR_STYLE = /(^|[;\s])(color|background(-color|-image)?)\s*:/i

function isPlain(doc: Document) {
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    if (!PLAIN_TAGS.has(el.tagName)) return false
    if (el.hasAttribute('color') || el.hasAttribute('bgcolor') || el.hasAttribute('background')) return false
    // Quotes get a border colour from most mail clients; that is not a design.
    if (el.tagName !== 'BLOCKQUOTE' && COLOUR_STYLE.test(el.getAttribute('style') ?? '')) return false
  }
  return true
}

/** A quote with nothing in it shows as a stray bar. */
function dropEmptyQuotes(doc: Document) {
  for (const q of Array.from(doc.querySelectorAll('blockquote')).reverse()) {
    if (!q.textContent?.trim() && !q.querySelector('img, video, hr')) q.remove()
  }
}

function sanitize(html: string, allowRemote: boolean, cidUrls: Record<string, string>, palette: Palette) {
  let blocked = false
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element
    // nodeName: SVG elements keep lower-case names ("a"), HTML ones are upper-case.
    const name = el.nodeName.toLowerCase()
    if (name === 'a' || name === 'area') {
      const href = (el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? '').trim()
      if (href && !LINK_OK.test(href)) {
        el.removeAttribute('href')
        el.removeAttribute('xlink:href')
      }
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noopener noreferrer nofollow')
    }
    for (const attr of ['src', 'background', 'poster', 'xlink:href', 'href']) {
      if ((attr === 'href' || attr === 'xlink:href') && (name === 'a' || name === 'area')) continue
      const v = el.getAttribute?.(attr)?.trim()
      if (!v) continue
      if (/^cid:/i.test(v)) {
        const url = cidUrls[v.slice(4).replace(/^<|>$/g, '')]
        if (url) el.setAttribute(attr, url)
        else el.removeAttribute(attr)
      } else if (!allowRemote && !LOCAL_SRC.test(v)) {
        el.removeAttribute(attr)
        blocked = true
      }
    }
    if (!allowRemote && el.hasAttribute?.('srcset')) {
      el.removeAttribute('srcset')
      blocked = true
    }
    const style = el.getAttribute?.('style')
    if (style && !allowRemote && CSS_REMOTE_HINT.test(style)) {
      const next = blockCss(style)
      if (next !== style || escapedRemote(style)) blocked = true
      el.setAttribute('style', next)
    }
  })
  let clean: string
  try {
    clean = DOMPurify.sanitize(html, {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['action', 'formaction', 'ping'],
      ADD_ATTR: ['target'],
    })
  } finally {
    DOMPurify.removeHook('afterSanitizeAttributes')
  }
  if (!allowRemote) {
    clean = clean.replace(/<style([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs: string, css: string) => {
      const next = blockCss(css)
      if (next !== css || escapedRemote(css)) blocked = true
      return `<style${attrs}>${next}</style>`
    })
  }
  const parsed = new DOMParser().parseFromString(clean, 'text/html')
  dropEmptyQuotes(parsed)
  const plain = isPlain(parsed)
  const base = 'html,body{margin:0;padding:0;font:14px/1.6 Inter,system-ui,sans-serif;word-wrap:break-word}' +
    'body>:first-child{margin-top:0}body>:last-child{margin-bottom:0}img{max-width:100%;height:auto}'
  const colours = plain
    ? `body{color:${palette.ink}}a{color:${palette.link}}` +
      `blockquote{margin:.4em 0 .4em .2em!important;padding-left:.9em!important;border-left:2px solid ${palette.line}!important;color:${palette.muted}}`
    : 'body{color:#1B1C20}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:3px solid #e5e1d8;color:#555}'
  // The policy goes first, so it covers everything after it.
  parsed.head.insertAdjacentHTML('afterbegin',
    `<meta http-equiv="Content-Security-Policy" content="${frameCsp(allowRemote)}"><style>${base}${colours}</style>`)
  return { doc: '<!DOCTYPE html>' + parsed.documentElement.outerHTML, blocked, plain }
}

/** Neutralises remote references in CSS (the frame's CSP blocks any that remain). */
function blockCss(css: string) {
  return css
    .replace(CSS_URL, (m, _q: string, url: string) => (LOCAL_SRC.test(url.trim()) ? m : 'none'))
    .replace(/@import[^;]*;?/gi, '')
    .replace(/image-set\([^)]*\)/gi, 'none')
}

/**
 * True when CSS escapes (u\72l(...)) spell a remote reference the rules above
 * cannot see. The frame's CSP stops the request either way; this only makes
 * sure the reader is offered "Show images".
 */
function escapedRemote(css: string) {
  if (!css.includes('\\')) return false
  const plain = css
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff) || 0xfffd))
    .replace(/\\(.)/g, '$1')
  return blockCss(plain) !== plain
}
