import { useCallback, useEffect, useState } from 'react'
import { displayName, shortDate, type EmailSummary } from '@tbi/jmap'
import { errorText, mail } from '../lib'
import { Icon } from './Icons'
import { Notice } from './Notice'
import type { View } from './MailApp'

const PAGE = 50

interface Props {
  view: View
  query?: string
  tick: number
  onChanged: () => void
  openThread: (threadId: string) => void
}

export function MessageList({ view, query, tick, onChanged, openThread }: Props) {
  const [emails, setEmails] = useState<EmailSummary[]>([])
  const [total, setTotal] = useState(0)
  const [position, setPosition] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Depend on stable values, not the view object (it is rebuilt whenever unread counts change).
  const mailboxId = view.mailbox?.id
  const filterKey = view.filter ? JSON.stringify(view.filter) : ''

  const load = useCallback(async () => {
    setError('')
    try {
      // A virtual "archive" view with no mailbox yet is simply empty.
      if (!mailboxId && !filterKey && !query) { setEmails([]); setTotal(0); return }
      const filter = filterKey ? (JSON.parse(filterKey) as Record<string, unknown>) : undefined
      const r = await mail.query({ mailboxId, filter, text: query, position, limit: PAGE })
      setEmails(r.emails)
      setTotal(r.total)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [mailboxId, filterKey, query, position])

  useEffect(() => { load() }, [load, tick])

  const selectedThreads = emails.filter((e) => selected.has(e.id)).map((e) => e.threadId)

  async function act(fn: (ids: string[]) => Promise<void>) {
    if (!selectedThreads.length) return
    try {
      const ids = await mail.threadEmailIds(selectedThreads)
      await fn(ids)
      setSelected(new Set())
      await load()
      onChanged()
    } catch (e) {
      setError(errorText(e))
    }
  }

  const allSelected = emails.length > 0 && emails.every((e) => selected.has(e.id))
  const anyUnread = emails.some((e) => selected.has(e.id) && !e.keywords.$seen)
  const role = view.mailbox?.role

  return (
    <section className="list" aria-label={view.label}>
      <div className="toolbar">
        <input type="checkbox" aria-label="Select all" checked={allSelected}
          onChange={() => setSelected(allSelected ? new Set() : new Set(emails.map((e) => e.id)))} />
        <button className="icon-btn" title="Refresh" onClick={() => load()}><Icon name="refresh" /></button>
        {selected.size > 0 && (
          <>
            {role !== 'archive' && <button className="icon-btn" title="Archive (e)" onClick={() => act((ids) => mail.archive(ids))}><Icon name="archive" /></button>}
            {role === 'junk'
              ? <button className="btn ghost" onClick={() => act((ids) => mail.notSpam(ids))}>Not spam</button>
              : <button className="icon-btn" title="Report spam" onClick={() => act((ids) => mail.reportSpam(ids))}><Icon name="spam" /></button>}
            {role === 'trash'
              ? <button className="btn ghost danger" onClick={() => confirm('Delete these conversations forever?') && act((ids) => mail.destroy(ids))}>Delete forever</button>
              : <button className="icon-btn" title="Delete (#)" onClick={() => act((ids) => mail.trash(ids))}><Icon name="trash" /></button>}
            <button className="icon-btn" title={anyUnread ? 'Mark as read' : 'Mark as unread'}
              onClick={() => act((ids) => mail.setSeen(ids, anyUnread))}>
              <Icon name={anyUnread ? 'mailOpen' : 'mail'} />
            </button>
          </>
        )}
        <span className="spacer" />
        <span className="muted small">
          {total ? `${position + 1}–${Math.min(position + PAGE, total)} of ${total}` : ''}
        </span>
        <button className="icon-btn" title="Newer" disabled={position === 0} onClick={() => setPosition(Math.max(0, position - PAGE))}><Icon name="chevronL" /></button>
        <button className="icon-btn" title="Older" disabled={position + PAGE >= total} onClick={() => setPosition(position + PAGE)}><Icon name="chevronR" /></button>
      </div>

      {error && <div className="pane-error"><Notice kind="error">{error}</Notice></div>}
      {!loading && !error && emails.length === 0 && (
        <div className="empty">{query ? 'No messages match your search.' : `Nothing in ${view.label}.`}</div>
      )}

      <ul className="rows">
        {emails.map((e) => {
          const unread = !e.keywords.$seen
          const flagged = !!e.keywords.$flagged
          const who = role === 'sent' || role === 'drafts' ? `To: ${displayName(e.to?.[0])}` : displayName(e.from?.[0])
          return (
            <li key={e.id} className={`row ${unread ? 'unread' : ''} ${selected.has(e.id) ? 'selected' : ''}`}
              onClick={() => openThread(e.threadId)}>
              <input type="checkbox" aria-label="Select" checked={selected.has(e.id)} onClick={(ev) => ev.stopPropagation()}
                onChange={() => {
                  const s = new Set(selected)
                  if (s.has(e.id)) s.delete(e.id)
                  else s.add(e.id)
                  setSelected(s)
                }} />
              <button className={`star ${flagged ? 'on' : ''}`} aria-label={flagged ? 'Unstar' : 'Star'}
                onClick={async (ev) => { ev.stopPropagation(); await mail.setFlagged([e.id], !flagged); load() }}>
                <Icon name="star" size={16} />
              </button>
              <span className="who">{who}</span>
              <span className="what">
                <span className="subject">{e.subject || '(no subject)'}</span>
                <span className="preview"> — {e.preview}</span>
              </span>
              {e.hasAttachment && <Icon name="clip" size={15} className="muted" />}
              <time dateTime={e.receivedAt}>{shortDate(e.receivedAt)}</time>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
