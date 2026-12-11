import { useEffect, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'

/**
 * Renders untrusted email HTML safely:
 * - DOMPurify strips scripts, event handlers, forms and other active content;
 * - the result goes into a sandboxed iframe that may not run scripts;
 * - remote images and CSS backgrounds are blocked until the reader allows them
 *   (they reveal when and where mail is opened: tracking pixels);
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

  return (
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
  )
}

const REMOTE = /^(https?:)?\/\//i
const CSS_URL = /url\(\s*(['"]?)(?:https?:)?\/\/[^)]*\1\s*\)/gi
// Non-global copy for .test(): a /g regex keeps lastIndex between calls.
const HAS_CSS_URL = new RegExp(CSS_URL.source, 'i')

function sanitize(html: string, allowRemote: boolean, cidUrls: Record<string, string>) {
  let blocked = false
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noopener noreferrer nofollow')
    }
    for (const attr of ['src', 'background', 'poster']) {
      const v = el.getAttribute?.(attr)
      if (!v) continue
      if (v.startsWith('cid:')) {
        const url = cidUrls[v.slice(4).replace(/^<|>$/g, '')]
        if (url) el.setAttribute(attr, url)
        else el.removeAttribute(attr)
      } else if (REMOTE.test(v) && !allowRemote) {
        el.removeAttribute(attr)
        el.removeAttribute('srcset')
        blocked = true
      }
    }
    const style = el.getAttribute?.('style')
    if (style && !allowRemote && HAS_CSS_URL.test(style)) {
      el.setAttribute('style', style.replace(CSS_URL, 'none'))
      blocked = true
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
      if (HAS_CSS_URL.test(css) || /@import/i.test(css)) blocked = true
      return `<style${attrs}>${css.replace(CSS_URL, 'none').replace(/@import[^;]+;/gi, '')}</style>`
    })
  }
  const base = `<style>html,body{margin:0;padding:0;font:14px/1.55 Inter,system-ui,sans-serif;color:#1B1C20;word-wrap:break-word}img{max-width:100%;height:auto}blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:3px solid #e5e1d8;color:#555}</style>`
  return { doc: /<head>/i.test(clean) ? clean.replace(/<head>/i, '<head>' + base) : base + clean, blocked }
}
