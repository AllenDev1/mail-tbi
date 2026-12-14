import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icons'

export interface ConfirmOptions {
  title: string
  body?: ReactNode
  confirmLabel: string
  icon?: IconName
  /** Red confirm button, for actions that are hard to undo. */
  destructive?: boolean
}

/** A themed replacement for window.confirm; open it with useConfirm(). */
export function ConfirmDialog({ title, body, confirmLabel, icon, destructive, onDone }: ConfirmOptions & { onDone: (ok: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null)

  // showModal() gives the backdrop, keeps focus inside, and turns Esc into a cancel.
  useEffect(() => {
    const d = ref.current
    if (!d || d.open) return
    d.showModal()
    d.querySelector<HTMLButtonElement>('.confirm-ok')?.focus()
  }, [])

  // Rendered at the end of <body> so styles of the page it was opened from can't reach it.
  return createPortal(
    <dialog ref={ref} className="confirm-dialog" aria-labelledby="confirm-title"
      onCancel={(e) => { e.preventDefault(); onDone(false) }}
      // A click on the dialog element itself (not its contents) is a click on the backdrop.
      onClick={(e) => { if (e.target === e.currentTarget) onDone(false) }}>
      <div className="confirm-box">
        {icon && <span className={`confirm-icon ${destructive ? 'destructive' : ''}`}><Icon name={icon} size={20} /></span>}
        <h3 id="confirm-title">{title}</h3>
        {body && <div className="confirm-body">{body}</div>}
        <div className="confirm-actions">
          <button type="button" className="btn ghost" onClick={() => onDone(false)}>Cancel</button>
          <button type="button" className={`btn confirm-ok ${destructive ? 'destructive' : 'primary'}`} onClick={() => onDone(true)}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  )
}
