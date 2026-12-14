'use dom'

// The message body: a contentEditable editor in a web view (an Expo DOM component), as
// React Native text inputs have no rich text. A format bar sits on top of the keyboard while
// the body has focus. Native code gets the text and HTML parts through onChange.
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type MouseEvent, type Ref } from 'react'
import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from 'expo/dom'
import { closest, htmlForSending, htmlToText, linkHtml, normalizeHref, sanitizeHtml, textToHtml } from '../lib/richtext'

export type RichEditorRef = DOMImperativeFactory & {
  /** Focuses the body with the caret at the start, above a quoted reply. */
  focusStart: () => void
}

export type EditorColors = {
  ink: string; muted: string; line: string; link: string; surface: string; sand: string; coral: string
  activeBg: string; activeInk: string
}

export type EditorBody = { text: string; html: string; edited: boolean }

// The web app's stroke icons (apps/web/src/components/Icons.tsx).
const PATHS = {
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M10 5h8M6 19h8M14 5l-4 14',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 20h14',
  strike: 'M4 12h16M16.5 7.5C15.7 6 14 5 12 5c-2.5 0-4.5 1.4-4.5 3.3 0 1.5 1 2.4 2.7 3M8 16.5C8.8 18 10.3 19 12.3 19c2.6 0 4.5-1.5 4.5-3.5 0-.6-.1-1.1-.4-1.5',
  listBullet: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  listNumber: 'M10 6h10M10 12h10M10 18h10M4 4.5l1.5-1V9M3.5 13.5a1.5 1.5 0 0 1 2.8.7c0 1.3-2.8 2.4-2.8 4.3h3',
  quote: 'M5 5v14M9 7h11M9 12h11M9 17h7',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  clearFormat: 'M7 5h11M13.5 5L10 15M4 4l16 16M7 19h6',
}
type IconName = keyof typeof PATHS

type Tool = { cmd: string; icon: IconName; label: string }
const TOOLS: (Tool | 'sep')[] = [
  { cmd: 'bold', icon: 'bold', label: 'Bold' },
  { cmd: 'italic', icon: 'italic', label: 'Italic' },
  { cmd: 'underline', icon: 'underline', label: 'Underline' },
  { cmd: 'strikeThrough', icon: 'strike', label: 'Strikethrough' },
  'sep',
  { cmd: 'insertUnorderedList', icon: 'listBullet', label: 'Bulleted list' },
  { cmd: 'insertOrderedList', icon: 'listNumber', label: 'Numbered list' },
  { cmd: 'quote', icon: 'quote', label: 'Quote' },
  'sep',
  { cmd: 'link', icon: 'link', label: 'Link' },
  { cmd: 'removeFormat', icon: 'clearFormat', label: 'Remove formatting' },
]
const STATEFUL = new Set(['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList'])

function Svg({ name }: { name: IconName }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
  )
}

export default function RichEditor({ ref, initialText, signature, colors, placeholder, onChange }: {
  ref: Ref<RichEditorRef>
  /** The body to start with, as plain text: a reply's quote, a forwarded message. */
  initialText: string
  /** Added under a new message once it has loaded; HTML wins over text. */
  signature: { html: string; text: string } | null
  colors: EditorColors
  placeholder: string
  onChange: (body: EditorBody) => Promise<void>
  dom?: DOMProps
}) {
  const editorRef = useRef<HTMLDivElement>(null)
  const edited = useRef(false)
  const signed = useRef(false)
  // The selection to restore when the link box closes: typing in the box moves it away.
  const saved = useRef<Range | null>(null)
  const [empty, setEmpty] = useState(!initialText)
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState<Record<string, boolean>>({})
  const [linkBox, setLinkBox] = useState<{ href: string; existing: boolean } | null>(null)

  const report = useCallback(() => {
    const ed = editorRef.current
    if (!ed) return
    setEmpty(!ed.textContent?.trim() && !ed.querySelector('li, blockquote'))
    void onChange({ text: htmlToText(ed), html: htmlForSending(ed), edited: edited.current })
  }, [onChange])

  // The starting body, once. Later prop changes must not overwrite what was typed.
  useEffect(() => {
    const ed = editorRef.current
    if (!ed) return
    ed.innerHTML = initialText ? textToHtml(initialText) : ''
    report()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The signature arrives after the identities load: added once, to new messages only.
  useEffect(() => {
    const ed = editorRef.current
    if (!ed || signed.current || initialText || !signature || (!signature.html && !signature.text)) return
    signed.current = true
    const sig = signature.html ? sanitizeHtml(signature.html) : textToHtml(signature.text)
    ed.insertAdjacentHTML('beforeend', `${textToHtml('\n\n-- ')}<div>${sig}</div>`)
    report()
  }, [signature, initialText, report])

  useDOMImperativeHandle(ref, () => ({
    focusStart: () => {
      const ed = editorRef.current
      if (!ed) return
      ed.focus()
      document.getSelection()?.collapse(ed, 0)
    },
  }), [])

  const refresh = useCallback(() => {
    const ed = editorRef.current, sel = document.getSelection()
    if (!ed || !sel?.anchorNode || !ed.contains(sel.anchorNode)) return
    const next: Record<string, boolean> = { quote: !!closest(sel.anchorNode, 'BLOCKQUOTE', ed), link: !!closest(sel.anchorNode, 'A', ed) }
    for (const cmd of STATEFUL) next[cmd] = document.queryCommandState(cmd)
    setActive(next)
  }, [])

  useEffect(() => {
    document.addEventListener('selectionchange', refresh)
    return () => document.removeEventListener('selectionchange', refresh)
  }, [refresh])

  function changed() {
    edited.current = true
    report()
    refresh()
  }

  function run(cmd: string) {
    const ed = editorRef.current
    if (!ed) return
    if (cmd === 'link') return openLink()
    ed.focus()
    if (cmd === 'quote') document.execCommand('formatBlock', false, active.quote ? 'div' : 'blockquote')
    else document.execCommand(cmd)
    changed()
  }

  function openLink() {
    const ed = editorRef.current, sel = document.getSelection()
    if (!ed || !sel?.rangeCount || !ed.contains(sel.anchorNode)) return
    const range = sel.getRangeAt(0).cloneRange()
    const current = closest(sel.anchorNode, 'A', ed)
    if (current) range.selectNodeContents(current)
    saved.current = range
    setLinkBox({ href: current?.getAttribute('href') ?? '', existing: !!current })
  }

  function closeLink(apply: 'set' | 'remove' | 'cancel') {
    const ed = editorRef.current, range = saved.current, box = linkBox
    setLinkBox(null)
    saved.current = null
    if (!ed || !range || !box) return
    ed.focus()
    const sel = document.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    if (apply === 'cancel') return
    if (apply === 'remove' || !box.href.trim()) {
      if (box.existing) document.execCommand('unlink')
    } else {
      const href = normalizeHref(box.href)
      if (!href) return
      if (range.toString()) document.execCommand('createLink', false, href)
      else document.execCommand('insertHTML', false, linkHtml(href, box.href.trim()))
    }
    changed()
  }

  /** Pastes as plain text, or as HTML kept to the tags the editor allows. */
  function paste(e: ClipboardEvent<HTMLDivElement>) {
    const html = e.clipboardData.getData('text/html')
    const text = e.clipboardData.getData('text/plain')
    if (!html && !text) return
    e.preventDefault()
    if (html) document.execCommand('insertHTML', false, sanitizeHtml(html))
    else document.execCommand('insertText', false, text)
  }

  // Bar buttons take no focus (mousedown is cancelled), so the editor keeps its selection and the keyboard stays up.
  const keep = (e: MouseEvent) => e.preventDefault()
  const showBar = focused || !!linkBox

  return (
    <div className="root" style={{
      ['--ink' as string]: colors.ink, ['--muted' as string]: colors.muted, ['--line' as string]: colors.line,
      ['--link' as string]: colors.link, ['--surface' as string]: colors.surface, ['--sand' as string]: colors.sand,
      ['--coral' as string]: colors.coral, ['--active-bg' as string]: colors.activeBg, ['--active-ink' as string]: colors.activeInk,
    }}>
      <style>{CSS}</style>
      <div ref={editorRef} className={`editor ${showBar ? 'with-bar' : ''}`} contentEditable suppressContentEditableWarning
        role="textbox" aria-multiline="true" aria-label={placeholder} data-placeholder={empty ? placeholder : undefined}
        onInput={changed} onPaste={paste}
        onFocus={() => { setFocused(true); refresh() }}
        onBlur={() => setFocused(false)} />

      {showBar && (
        <div className="bar" role="toolbar" aria-label="Formatting">
          {linkBox ? (
            <form className="link" onSubmit={(e) => { e.preventDefault(); closeLink('set') }}>
              <input autoFocus type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                placeholder="Web address or email" aria-label="Link to" value={linkBox.href}
                onChange={(e) => setLinkBox({ ...linkBox, href: e.target.value })} />
              {linkBox.existing && <button type="button" className="text" onMouseDown={keep} onClick={() => closeLink('remove')}>Remove</button>}
              <button type="button" className="text" onMouseDown={keep} onClick={() => closeLink('cancel')}>Cancel</button>
              <button type="submit" className="text strong" onMouseDown={keep}>Done</button>
            </form>
          ) : TOOLS.map((t, i) => t === 'sep'
            ? <span key={i} className="sep" />
            : (
              <button key={t.cmd} type="button" className={active[t.cmd] ? 'on' : ''} aria-label={t.label}
                aria-pressed={t.cmd in active ? !!active[t.cmd] : undefined} onMouseDown={keep} onClick={() => run(t.cmd)}>
                <Svg name={t.icon} />
              </button>
            ))}
        </div>
      )}
    </div>
  )
}

const CSS = `
html, body { margin: 0; height: 100%; background: var(--surface); }
body { -webkit-text-size-adjust: 100%; -webkit-tap-highlight-color: transparent; }
.root { min-height: 100%; background: var(--surface); color: var(--ink);
  font: 16px/23px -apple-system, BlinkMacSystemFont, system-ui, Roboto, sans-serif; }
.editor { min-height: 100vh; box-sizing: border-box; padding: 14px 16px 40px; outline: none; caret-color: var(--coral);
  overflow-wrap: anywhere; }
.editor.with-bar { padding-bottom: 72px; }
.editor[data-placeholder]::before { content: attr(data-placeholder); color: var(--muted); position: absolute; pointer-events: none; }
.editor blockquote { margin: 4px 0 4px 2px; padding-left: 12px; border-left: 2px solid var(--line); color: var(--muted); }
.editor ul, .editor ol { margin: 4px 0; padding-left: 28px; }
.editor a { color: var(--link); }
.bar { position: fixed; left: 0; right: 0; bottom: 0; display: flex; align-items: center; gap: 2px;
  padding: 6px 8px calc(6px + env(safe-area-inset-bottom)); background: var(--surface); border-top: 1px solid var(--line);
  overflow-x: auto; scrollbar-width: none; }
.bar::-webkit-scrollbar { display: none; }
.bar button { flex: none; width: 40px; height: 40px; border: 0; border-radius: 10px; background: none; color: var(--ink);
  display: flex; align-items: center; justify-content: center; padding: 0; font: inherit; }
.bar button:active { background: var(--sand); }
.bar button.on { background: var(--active-bg); color: var(--active-ink); }
.bar .sep { flex: none; width: 1px; height: 22px; background: var(--line); margin: 0 4px; }
.link { flex: 1; display: flex; align-items: center; gap: 4px; }
.link input { flex: 1; min-width: 0; height: 38px; box-sizing: border-box; padding: 0 12px; border-radius: 10px;
  border: 1.5px solid var(--coral); background: var(--surface); color: var(--ink); font: inherit; outline: none; }
.bar .link button.text { width: auto; padding: 0 8px; color: var(--link); font-size: 15px; }
.bar .link button.strong { font-weight: 700; }
`
