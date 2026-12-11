import { useEffect, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'

/**
 * Renders untrusted email HTML safely:
 * - DOMPurify strips scripts, event handlers, forms and other active content;
 * - the result goes into a sandboxed iframe that may not run scripts;
 * - remote images and CSS backgrounds are blocked until the reader allows them
 *   (they reveal when and where mail is opened: tracking pixels), both by
 *   rewriting and by a Content-Security-Policy inside the frame;
 * - links open in a new tab without a referrer.
 */
export function HtmlFrame({ html, allowRemote, cidUrls, onBlocked }: {
  html: string
  allowRemote: boolean
  cidUrls: Record<string, string>
  onBlocked: (blocked: boolean) => void
}) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(120)

  const { doc, blocked } = useMemo(() => sanitize(html, allowRemote, cidUrls), [html, allowRemote, cidUrls])
  useEffect(() => onBlocked(blocked), [blocked, onBlocked])

  useEffect(() => {
    const frame = ref.current
    if (!frame) return
    let ro: ResizeObserver | undefined
    const fit = () => {
      const body = frame.contentDocument?.body
      if (body) setHeight(Math.max(60, body.scrollHeight + 24))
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

  // The sheet keeps email (written for white paper) on white in dark mode.
  return (
    <div className="html-frame-sheet">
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

function sanitize(html: string, allowRemote: boolean, cidUrls: Record<string, string>) {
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
  const head = `<meta http-equiv="Content-Security-Policy" content="${frameCsp(allowRemote)}">` +
    `<style>html,body{margin:0;padding:0;font:14px/1.55 Inter,system-ui,sans-serif;color:#1B1C20;word-wrap:break-word}img{max-width:100%;height:auto}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:3px solid #e5e1d8;color:#555}</style>`
  return { doc: /<head>/i.test(clean) ? clean.replace(/<head>/i, '<head>' + head) : head + clean, blocked }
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
