import { useCallback, useEffect, useState } from 'react'
import { displayName, shortDate, type EmailSummary } from '@tbi/jmap'
import { errorText, mail } from '../lib'
import { Icon } from './Icons'
import { Notice } from './Notice'
import { useConfirm } from '../useConfirm'
import { conversations, undoable, type Notify } from '../undo'
import type { View } from './MailApp'

const PAGE = 50

interface Props {
  view: View
  query?: string
  tick: number
  onChanged: () => void
  openThread: (threadId: string) => void
  notify: Notify
}

export function MessageList({ view, query, tick, onChanged, openThread, notify }: Props) {
  const [emails, setEmails] = useState<EmailSummary[]>([])
  const [total, setTotal] = useState(0)
  const [position, setPosition] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [confirm, confirmDialog] = useConfirm()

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

  /** Runs an action on the selected conversations and says what happened ("3 conversations archived." · Undo). */
  async function act(fn: (ids: string[]) => Promise<void>, done: { what: string; view?: string; final?: boolean }) {
    if (!selectedThreads.length) return
    const text = `${conversations(selectedThreads.length)} ${done.what}.`
    try {
      const ids = await mail.threadEmailIds(selectedThreads)
      const undo = done.final ? (await fn(ids), undefined) : await undoable(ids, () => fn(ids))
      setSelected(new Set())
      await load()
      onChanged()
      notify({ text, view: done.view, undo })
    } catch (e) {
      setError(errorText(e))
    }
  }

  const allSelected = emails.length > 0 && emails.every((e) => selected.has(e.id))
  const anyUnread = emails.some((e) => selected.has(e.id) && !e.keywords.$seen)
  const role = view.mailbox?.role
  const n = selectedThreads.length
  const them = n === 1 ? 'this conversation' : `these ${n} conversations`
  const They = n === 1 ? 'It' : 'They'

  async function askTrash() {
    if (await confirm({ title: `Delete ${them}?`, icon: 'trash', destructive: true, confirmLabel: 'Delete', body: <p>{They} move to Trash.</p> })) {
      act((ids) => mail.trash(ids), { what: 'moved to Trash', view: 'trash' })
    }
  }
  async function askDestroy() {
    if (await confirm({
      title: `Delete ${them} forever?`, icon: 'trash', destructive: true, confirmLabel: 'Delete forever',
      body: <p>{They} will be gone for good. This can't be undone.</p>,
    })) act((ids) => mail.destroy(ids), { what: 'deleted forever', final: true })
  }
  async function askSpam() {
    if (await confirm({
      title: n === 1 ? 'Report as spam?' : `Report ${n} conversations as spam?`, icon: 'spam', destructive: true, confirmLabel: 'Report spam',
      body: <p>{They} move to Spam, and the spam filter learns from {n === 1 ? 'it' : 'them'} to catch similar mail.</p>,
    })) act((ids) => mail.reportSpam(ids), { what: 'reported as spam', view: 'junk' })
  }

  return (
    <section className="list" aria-label={view.label}>
      {confirmDialog}
      <div className="toolbar">
        <input type="checkbox" aria-label="Select all" checked={allSelected}
          onChange={() => setSelected(allSelected ? new Set() : new Set(emails.map((e) => e.id)))} />
        <button className="icon-btn" title="Refresh" onClick={() => load()}><Icon name="refresh" /></button>
        {selected.size > 0 && (
          <>
            {(role === 'archive' || role === 'trash') && (
              <button className="tool-btn" onClick={() => act((ids) => mail.moveToInbox(ids), { what: 'moved to Inbox', view: 'inbox' })}>
                <Icon name="inbox" size={17} /><span>Move to Inbox</span>
              </button>
            )}
            {role !== 'archive' && (
              <button className="tool-btn" onClick={() => act((ids) => mail.archive(ids), { what: 'archived', view: 'archive' })}>
                <Icon name="archive" size={17} /><span>Archive</span>
              </button>
            )}
            {role === 'junk'
              ? <button className="tool-btn" onClick={() => act((ids) => mail.notSpam(ids), { what: 'moved to Inbox', view: 'inbox' })}><Icon name="inbox" size={17} /><span>Not spam</span></button>
              : <button className="tool-btn" title="Report spam" onClick={askSpam}><Icon name="spam" size={17} /><span>Spam</span></button>}
            {role === 'trash'
              ? <button className="tool-btn danger" onClick={askDestroy}><Icon name="trash" size={17} /><span>Delete forever</span></button>
              : <button className="tool-btn" onClick={askTrash}><Icon name="trash" size={17} /><span>Delete</span></button>}
            <button className="tool-btn" onClick={() => act((ids) => mail.setSeen(ids, anyUnread), { what: anyUnread ? 'marked as read' : 'marked as unread' })}>
              <Icon name={anyUnread ? 'mailOpen' : 'mail'} size={17} /><span>{anyUnread ? 'Mark read' : 'Mark unread'}</span>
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
