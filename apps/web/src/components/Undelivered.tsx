import type { DeliveryFailure } from '@tbi/jmap'
import { href } from '../lib'
import { Icon } from './Icons'
import { Notice } from './Notice'

/**
 * Recipients a message could not be delivered to: what happened and what to do, in plain words.
 * The mail server's own reply is kept under "Technical details" for whoever has to fix it.
 */
export function Undelivered({ failed, isAdmin, onDismiss }: {
  failed: DeliveryFailure[]
  isAdmin: boolean
  onDismiss: () => void
}) {
  // Several recipients often fail for the same reason: say what to do once.
  const advice = [...new Set(failed.map((f) => f.problem === 'sender-not-trusted' && isAdmin ? 'admin-dns' : f.advice))]
  const details = failed.map((f) => `${f.email}\n${f.detail}`).join('\n\n')

  return (
    <div className="toast" data-testid="undelivered">
      <Notice kind="error" onDismiss={onDismiss}>
        <b>Not delivered</b>
        <ul className="undelivered-list">
          {failed.map((f) => <li key={f.email}><b>{f.email}</b>: {f.reason}</li>)}
        </ul>
        {advice.map((a) => (
          <p key={a} className="undelivered-advice">
            {a === 'admin-dns'
              ? <>Check the sending domain's DNS records under <a href={href({ view: 'admin', tab: 'domains' })} onClick={onDismiss}>Domains</a>, then send it again.</>
              : a}
          </p>
        ))}
        <details className="undelivered-details">
          <summary>Technical details</summary>
          <pre>{details}</pre>
          <button type="button" className="btn ghost small-btn" onClick={() => navigator.clipboard?.writeText(details)}>
            <Icon name="copy" size={14} /> Copy
          </button>
        </details>
        <p className="muted small">The message is saved in Sent.</p>
      </Notice>
    </div>
  )
}
