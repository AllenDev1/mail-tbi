import { useEffect, useRef, useState } from 'react'
import { errorText, navigate } from '../lib'
import type { ActionNotice } from '../undo'
import { Icon } from './Icons'

const SHOW_MS = 8000

/**
 * The note shown after mail is moved: "Conversation moved to Trash · Undo · View".
 * It stays while hovered or focused, and goes away by itself otherwise.
 */
export function ActionToast({ notice, onUndone, onClose }: { notice: ActionNotice; onUndone: () => void; onClose: () => void }) {
  const [state, setState] = useState<'shown' | 'undoing' | 'undone' | { error: string }>('shown')
  const [held, setHeld] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (held || state === 'undoing') return
    const t = window.setTimeout(onClose, state === 'shown' ? SHOW_MS : 4000)
    return () => window.clearTimeout(t)
  }, [held, state, onClose])

  async function undo() {
    if (!notice.undo) return
    setState('undoing')
    try {
      await notice.undo()
      setState('undone')
      onUndone()
    } catch (e) {
      setState({ error: errorText(e) })
    }
  }

  // z undoes, as in Gmail (not while typing).
  useEffect(() => {
    if (!notice.undo || state !== 'shown') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'z' || e.metaKey || e.ctrlKey || e.altKey) return
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable], dialog')) return
      e.preventDefault()
      undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const text = state === 'undoing' ? 'Undoing…'
    : state === 'undone' ? 'Action undone.'
    : typeof state === 'object' ? `Couldn't undo: ${state.error}`
    : notice.text

  return (
    <div ref={ref} className="action-toast" role="status" aria-live="polite"
      onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)} onBlur={(e) => { if (!ref.current?.contains(e.relatedTarget as Node)) setHeld(false) }}>
      <span className="action-toast-text">{text}</span>
      {state === 'shown' && notice.undo && <button type="button" className="action-toast-btn" title="Undo (z)" onClick={undo}>Undo</button>}
      {state === 'shown' && notice.view && (
        <button type="button" className="action-toast-btn" onClick={() => { navigate({ view: 'mail', mailbox: notice.view! }); onClose() }}>View</button>
      )}
      <button type="button" className="action-toast-close" aria-label="Dismiss" onClick={onClose}><Icon name="close" size={16} /></button>
    </div>
  )
}
