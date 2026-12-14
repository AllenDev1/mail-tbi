import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { displayName, type EmailAddress } from '@tbi/jmap'
import { Icon } from './Icons'

/**
 * The card that opens when a sender or recipient is clicked in a message:
 * write to them, copy their address, or find the mail exchanged with them.
 */
export function ContactCard({ address, anchor, onClose, onEmail, onSearch }: {
  address: EmailAddress
  anchor: HTMLElement
  onClose: () => void
  onEmail: () => void
  onSearch: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  const name = displayName(address)
  const hasName = !!address.name?.trim()

  // Under the address, or above it when there is no room below; kept inside the window.
  useLayoutEffect(() => {
    const card = ref.current
    if (!card) return
    const a = anchor.getBoundingClientRect(), c = card.getBoundingClientRect()
    const top = a.bottom + 6 + c.height > innerHeight - 8 ? a.top - c.height - 6 : a.bottom + 6
    card.style.top = `${Math.max(8, top)}px`
    card.style.left = `${Math.max(8, Math.min(a.left, innerWidth - c.width - 8))}px`
    card.querySelector<HTMLButtonElement>('button')?.focus()
  }, [anchor])

  useEffect(() => {
    const outside = (e: MouseEvent) => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !anchor.contains(t)) onClose()
    }
    // Capture phase, so Escape closes the card without also leaving the message.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onClose(); anchor.focus() }
    }
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    document.addEventListener('mousedown', outside)
    window.addEventListener('keydown', key, true)
    window.addEventListener('scroll', away, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', outside)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', away, true)
      window.removeEventListener('resize', onClose)
    }
  }, [anchor, onClose])

  async function copy() {
    try {
      await navigator.clipboard.writeText(address.email)
      setCopied(true)
    } catch { /* clipboard blocked: the address is selectable on the card */ }
  }

  return createPortal(
    <div ref={ref} className="contact-card" role="dialog" aria-label={`Contact ${name}`}>
      <div className="contact-head">
        <span className="avatar">{name[0]?.toUpperCase()}</span>
        <div>
          {hasName && <b>{name}</b>}
          <span className={hasName ? 'muted small' : ''}>{address.email}</span>
        </div>
      </div>
      <div className="contact-actions">
        <button type="button" onClick={onEmail}><Icon name="pencil" size={17} /> Send email</button>
        <button type="button" onClick={copy}>
          <Icon name={copied ? 'check' : 'copy'} size={17} /> {copied ? 'Copied' : 'Copy email address'}
        </button>
        <button type="button" onClick={onSearch}><Icon name="search" size={17} /> Find emails with {hasName ? name.split(/\s+/)[0] : 'this address'}</button>
      </div>
    </div>,
    document.body,
  )
}
