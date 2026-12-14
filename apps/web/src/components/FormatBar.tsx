// Gmail-style formatting bar for the compose editor.
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'
import { Icon, type IconName } from './Icons'
import { closest, editLink } from '../richtext'

const COLORS = ['#d93025', '#e8710a', '#c28a00', '#188038', '#12857f', '#1a73e8', '#5b3fd1', '#9334e6', '#c5221f', '#5f6368']

type Tool = { cmd: string; icon: IconName; title: string; stateful?: boolean }
const TOOLS: (Tool | 'sep' | 'color' | 'link' | 'quote')[] = [
  { cmd: 'undo', icon: 'undo', title: 'Undo (Ctrl+Z)' },
  { cmd: 'redo', icon: 'redo', title: 'Redo (Ctrl+Y)' },
  'sep',
  { cmd: 'bold', icon: 'bold', title: 'Bold (Ctrl+B)', stateful: true },
  { cmd: 'italic', icon: 'italic', title: 'Italic (Ctrl+I)', stateful: true },
  { cmd: 'underline', icon: 'underline', title: 'Underline (Ctrl+U)', stateful: true },
  { cmd: 'strikeThrough', icon: 'strike', title: 'Strikethrough', stateful: true },
  'color',
  'sep',
  { cmd: 'insertOrderedList', icon: 'listNumber', title: 'Numbered list', stateful: true },
  { cmd: 'insertUnorderedList', icon: 'listBullet', title: 'Bulleted list', stateful: true },
  'quote',
  'sep',
  'link',
  { cmd: 'removeFormat', icon: 'clearFormat', title: 'Remove formatting' },
]

export function FormatBar({ editorRef }: { editorRef: RefObject<HTMLDivElement | null> }) {
  const [active, setActive] = useState<Record<string, boolean>>({})
  const [palette, setPalette] = useState(false)
  const [color, setColor] = useState(COLORS[0])
  const barRef = useRef<HTMLDivElement>(null)

  const refresh = useCallback(() => {
    const ed = editorRef.current, sel = document.getSelection()
    if (!ed || !sel?.anchorNode || !ed.contains(sel.anchorNode)) return
    const next: Record<string, boolean> = { quote: !!closest(sel.anchorNode, 'BLOCKQUOTE', ed), link: !!closest(sel.anchorNode, 'A', ed) }
    for (const t of TOOLS) if (typeof t === 'object' && t.stateful) next[t.cmd] = document.queryCommandState(t.cmd)
    setActive(next)
  }, [editorRef])

  useEffect(() => {
    document.addEventListener('selectionchange', refresh)
    return () => document.removeEventListener('selectionchange', refresh)
  }, [refresh])

  useEffect(() => {
    if (!palette) return
    const close = (e: MouseEvent) => { if (!barRef.current?.contains(e.target as Node)) setPalette(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [palette])

  function run(cmd: string, value?: string) {
    editorRef.current?.focus()
    document.execCommand(cmd, false, value)
    refresh()
  }

  function toggleQuote() {
    const ed = editorRef.current
    if (!ed) return
    ed.focus()
    document.execCommand('formatBlock', false, active.quote ? 'div' : 'blockquote')
    refresh()
  }

  // Buttons take no focus (mousedown is cancelled), so the editor keeps its selection.
  const keep = (e: ReactMouseEvent) => e.preventDefault()

  return (
    <div className="format-bar" ref={barRef} role="toolbar" aria-label="Formatting">
      {TOOLS.map((t, i) => {
        if (t === 'sep') return <span key={i} className="sep" />
        if (t === 'color') return (
          <button key={i} type="button" className={`icon-btn ${palette ? 'on' : ''}`} title="Text colour" aria-expanded={palette}
            onMouseDown={keep} onClick={() => setPalette(!palette)}>
            <span className="color-glyph"><Icon name="textColor" size={17} /><i style={{ background: color }} /></span>
          </button>
        )
        if (t === 'quote') return (
          <button key={i} type="button" className={`icon-btn ${active.quote ? 'on' : ''}`} title="Quote" aria-pressed={!!active.quote}
            onMouseDown={keep} onClick={toggleQuote}><Icon name="quote" size={17} /></button>
        )
        if (t === 'link') return (
          <button key={i} type="button" className={`icon-btn ${active.link ? 'on' : ''}`} title="Link (Ctrl+K)"
            onMouseDown={keep} onClick={() => { if (editorRef.current) editLink(editorRef.current); refresh() }}><Icon name="link" size={17} /></button>
        )
        return (
          <button key={i} type="button" className={`icon-btn ${active[t.cmd] ? 'on' : ''}`} title={t.title}
            aria-pressed={t.stateful ? !!active[t.cmd] : undefined} onMouseDown={keep} onClick={() => run(t.cmd)}>
            <Icon name={t.icon} size={17} />
          </button>
        )
      })}
      {palette && (
        <div className="format-palette" role="menu" aria-label="Text colour">
          {COLORS.map((c) => (
            <button key={c} type="button" role="menuitem" title={c} style={{ background: c }} onMouseDown={keep}
              onClick={() => { run('foreColor', c); setColor(c); setPalette(false) }} />
          ))}
        </div>
      )}
    </div>
  )
}
