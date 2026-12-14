import type { ReactNode } from 'react'
import { Icon, type IconName } from './Icons'

export type NoticeKind = 'info' | 'warn' | 'error' | 'ok'

const ICONS: Record<NoticeKind, IconName> = { info: 'info', warn: 'alert', error: 'alert', ok: 'check' }

/** A message in body text on a neutral box; the colour is only in the left stripe and the icon. */
export function Notice({ kind = 'info', icon, children, action, onRetry, className = '' }: {
  kind?: NoticeKind
  /** Replaces the kind's usual icon. */
  icon?: IconName
  children: ReactNode
  /** A button or link at the right, e.g. "Show images". */
  action?: ReactNode
  onRetry?: () => void
  className?: string
}) {
  return (
    <div className={`callout ${kind} ${className}`.trim()} role={kind === 'error' || kind === 'warn' ? 'alert' : 'status'}>
      <Icon name={icon ?? ICONS[kind]} />
      <div className="callout-text">{children}</div>
      {action}
      {onRetry && (
        <button type="button" className="btn ghost small-btn" onClick={onRetry}>
          <Icon name="refresh" size={14} /> Try again
        </button>
      )}
    </div>
  )
}
