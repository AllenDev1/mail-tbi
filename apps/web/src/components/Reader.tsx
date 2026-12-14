import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  assess, displayName, formatAddressList, htmlOf, messageDate, previewWithoutQuote, quote, replySubject, textOf,
  type Email, type EmailAddress, type Mailbox, type Me,
} from '@tbi/jmap'
import { COMPANY_NAMES, errorText, mail } from '../lib'
import { Icon } from './Icons'
import { Notice } from './Notice'
import { HtmlFrame } from './HtmlFrame'
import { ContactCard } from './ContactCard'
import { useConfirm } from '../useConfirm'
import { undoable, type Notify } from '../undo'
import type { ComposeInit } from './Compose'

interface Props {
  threadId: string
  me: Me
  tick: number
  currentMailbox?: Mailbox
  onBack: () => void
  onCompose: (c: ComposeInit) => void
  onSearch: (query: string) => void
  notify: Notify
}

export function Reader({ threadId, me, tick, currentMailbox, onBack, onCompose, onSearch, notify }: Props) {
  const [emails, setEmails] = useState<Email[] | null>(null)
  const [contact, setContact] = useState<{ address: EmailAddress; anchor: HTMLElement } | null>(null)
  const closeContact = useCallback(() => setContact(null), [])
  // Clicking the same address again closes its card.
  const openContact = useCallback((address: EmailAddress, anchor: HTMLElement) =>
    setContact((c) => (c?.anchor === anchor ? null : { address, anchor })), [])
  const [error, setError] = useState('')
  const [confirm, confirmDialog] = useConfirm()
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const load = useCallback(async () => {
    try {
      const list = await mail.thread(threadId)
      setEmails(list)
      const shown = uniqueMessages(list)
      setExpanded((prev) => (prev.size ? prev : new Set([shown[shown.length - 1]?.id, ...shown.filter((e) => !e.keywords.$seen).map((e) => e.id)])))
      const unread = list.filter((e) => !e.keywords.$seen).map((e) => e.id)
      if (unread.length) await mail.setSeen(unread, true)
    } catch (e) {
      setError(errorText(e))
    }
  }, [threadId])

  useEffect(() => { load() }, [load, tick])

  // Every copy (Sent and Inbox ones of mail to myself): actions apply to all of them.
  const ids = () => (emails ?? []).map((e) => e.id)
  const shown = useMemo(() => uniqueMessages(emails ?? []), [emails])

  // Keyboard: e archive, # delete, r reply, Escape back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Not while typing, and not while a dialog (e.g. a confirmation) is open: it handles its own keys.
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable], dialog') || e.metaKey || e.ctrlKey) return
      if (document.querySelector('dialog[open]')) return
      const handlers: Record<string, () => void> = {
        Escape: onBack,
        e: archive,
        '#': askDelete,
        r: () => { if (shown.length) reply(shown[shown.length - 1], false) },
      }
      const fn = handlers[e.key]
      if (fn) {
        e.preventDefault() // keep the key out of the composer that may open next
        fn()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /** Runs an action on the whole conversation, goes back to the list, and says what happened (with Undo). */
  async function act(run: () => Promise<void>, done: { text: string; view?: string; final?: boolean }) {
    try {
      const undo = done.final ? (await run(), undefined) : await undoable(ids(), run)
      onBack()
      notify({ text: done.text, view: done.view, undo })
    } catch (e) {
      setError(errorText(e))
    }
  }

  function archive() { act(() => mail.archive(ids()), { text: 'Conversation archived.', view: 'archive' }) }
  function moveToInbox() { act(() => mail.moveToInbox(ids()), { text: 'Conversation moved to Inbox.', view: 'inbox' }) }
  function notSpam() { act(() => mail.notSpam(ids()), { text: 'Conversation moved to Inbox.', view: 'inbox' }) }
  function markUnread() { act(() => mail.setSeen(ids(), false), { text: 'Conversation marked as unread.' }) }

  const count = shown.length
  const inTrash = currentMailbox?.role === 'trash'

  async function askDelete() {
    const ok = await confirm(inTrash
      ? {
          title: 'Delete forever?', icon: 'trash', destructive: true, confirmLabel: 'Delete forever',
          body: <p>{count > 1 ? `All ${count} messages in this conversation` : 'This message'} will be gone for good. This can't be undone.</p>,
        }
      : {
          title: 'Delete this conversation?', icon: 'trash', destructive: true, confirmLabel: 'Delete',
          body: <p>{count > 1 ? `All ${count} messages in it move` : 'It moves'} to Trash.</p>,
        })
    if (!ok) return
    if (inTrash) act(() => mail.destroy(ids()), { text: 'Conversation deleted forever.', final: true })
    else act(() => mail.trash(ids()), { text: 'Conversation moved to Trash.', view: 'trash' })
  }

  async function askSpam() {
    const sender = emails?.[0]?.from?.[0]
    const ok = await confirm({
      title: 'Report as spam?', icon: 'spam', destructive: true, confirmLabel: 'Report spam',
      body: <p>{sender ? <>The conversation from <b>{displayName(sender)}</b></> : 'The conversation'} moves to Spam,
        and the spam filter learns from it to catch similar mail.</p>,
    })
    if (ok) act(() => mail.reportSpam(ids()), { text: 'Conversation reported as spam.', view: 'junk' })
  }

  function reply(e: Email, all: boolean) {
    const mine = me.login.toLowerCase()
    const to = e.replyTo?.length ? e.replyTo : e.from ?? []
    const cc = all ? [...(e.to ?? []), ...(e.cc ?? [])].filter((a) => a.email.toLowerCase() !== mine && !to.some((t) => t.email === a.email)) : []
    onCompose({
      to: formatAddressList(to),
      cc: formatAddressList(cc),
      subject: replySubject(e.subject, 'Re'),
      text: quote(e),
      inReplyTo: e.messageId,
      references: [...(e.references ?? []), ...(e.messageId ?? [])],
      from: pickFrom(e, me),
    })
  }

  function forward(e: Email) {
    onCompose({
      subject: replySubject(e.subject, 'Fwd'),
      text: `\n\n---------- Forwarded message ----------\nFrom: ${formatAddressList(e.from)}\nDate: ${new Date(e.receivedAt).toLocaleString()}\nSubject: ${e.subject ?? ''}\nTo: ${formatAddressList(e.to)}\n\n${textOf(e)}`,
      attachments: e.attachments.filter((a) => a.blobId).map((a) => ({ blobId: a.blobId!, type: a.type, name: a.name ?? 'attachment', size: a.size })),
      from: pickFrom(e, me),
    })
  }

  if (error) return <section className="reader"><div className="pane-error"><Notice kind="error">{error}</Notice></div></section>
  if (!emails) return <section className="reader"><p className="muted pad">Loading…</p></section>

  const subject = shown[shown.length - 1]?.subject || '(no subject)'
  const role = currentMailbox?.role

  return (
    <section className="reader">
      <div className="toolbar">
        <button className="icon-btn" title="Back (Esc)" onClick={onBack}><Icon name="back" /></button>
        <span className="toolbar-sep" aria-hidden />
        {(role === 'archive' || role === 'trash') && (
          <button className="tool-btn" title="Move to Inbox" onClick={moveToInbox}><Icon name="inbox" size={17} /><span>Move to Inbox</span></button>
        )}
        {role !== 'archive' && <button className="tool-btn" title="Archive (e)" onClick={archive}><Icon name="archive" size={17} /><span>Archive</span></button>}
        {role === 'junk'
          ? <button className="tool-btn" onClick={notSpam}><Icon name="inbox" size={17} /><span>Not spam</span></button>
          : <button className="tool-btn" title="Report spam" onClick={askSpam}><Icon name="spam" size={17} /><span>Spam</span></button>}
        <button className="tool-btn" title={inTrash ? 'Delete forever (#)' : 'Delete (#)'} onClick={askDelete}>
          <Icon name="trash" size={17} /><span>{inTrash ? 'Delete forever' : 'Delete'}</span>
        </button>
        <span className="toolbar-sep" aria-hidden />
        <button className="tool-btn" title="Mark as unread" onClick={markUnread}><Icon name="mail" size={17} /><span>Mark unread</span></button>
        {count > 1 && <span className="spacer" />}
        {count > 1 && <span className="muted small thread-count">{count} messages</span>}
      </div>
      <div className="thread">
        <h2 className="thread-subject">{subject}</h2>
        {shown.map((e) => (
          <Message key={e.id} email={e} me={me} open={expanded.has(e.id)}
            toggle={() => setExpanded((s) => { const n = new Set(s); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n })}
            onReply={(all) => reply(e, all)} onForward={() => forward(e)} onContact={openContact} />
        ))}
      </div>
      {confirmDialog}
      {contact && (
        <ContactCard address={contact.address} anchor={contact.anchor} onClose={closeContact}
          onEmail={() => { onCompose({ to: formatAddressList([contact.address]) }); setContact(null) }}
          onSearch={() => { onSearch(contact.address.email); setContact(null) }} />
      )}
    </section>
  )
}

/**
 * One entry per message: mail sent to myself is in the thread twice (the Sent
 * copy and the delivered one), with the same Message-ID.
 */
function uniqueMessages(list: Email[]): Email[] {
  const seen = new Set<string>()
  return list.filter((e) => {
    const key = e.messageId?.[0]
    if (!key) return true
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Reply from whichever of my addresses the message was sent to (matters with several domains). */
function pickFrom(e: Email, me: Me): string | undefined {
  const mine = new Set(me.addresses.map((a) => a.toLowerCase()))
  return [...(e.to ?? []), ...(e.cc ?? [])].find((a) => mine.has(a.email.toLowerCase()))?.email
}

function Message({ email, me, open, toggle, onReply, onForward, onContact }: {
  email: Email; me: Me; open: boolean; toggle: () => void; onReply: (all: boolean) => void; onForward: () => void
  onContact: (a: EmailAddress, anchor: HTMLElement) => void
}) {
  const sec = useMemo(() => assess(email, me.domains, COMPANY_NAMES), [email, me.domains])
  const internal = !sec.external
  const [allowRemote, setAllowRemote] = useState(internal)
  const [blocked, setBlocked] = useState(false)
  const [cidUrls, setCidUrls] = useState<Record<string, string>>({})
  const [links, setLinks] = useState<Record<string, string>>({})
  const html = htmlOf(email)

  useEffect(() => {
    const parts = [...email.attachments, ...email.htmlBody].filter((p) => p.blobId)
    Promise.all(parts.map(async (p) => [p, await mail.downloadUrl(p.blobId!, p.name ?? 'file', p.type)] as const)).then((pairs) => {
      const cids: Record<string, string> = {}
      const dl: Record<string, string> = {}
      for (const [p, url] of pairs) {
        if (p.cid) cids[p.cid.replace(/^<|>$/g, '')] = url
        dl[p.blobId!] = url
      }
      setCidUrls(cids)
      setLinks(dl)
    })
  }, [email])

  const onBlocked = useCallback((b: boolean) => setBlocked(b), [])
  const from = email.from?.[0]

  return (
    <article className={`message ${open ? 'open' : ''}`}>
      <header onClick={toggle}>
        <span className="avatar">{displayName(from)[0]?.toUpperCase()}</span>
        <div className="from">
          {from
            ? <Addr address={from} onContact={onContact}><b>{displayName(from)}</b> <span className="muted">&lt;{from.email}&gt;</span></Addr>
            : <b>{displayName(from)}</b>}
          {sec.external && <span className="chip external" title="Sent from outside the company">External</span>}
          {open
            ? <div className="muted small">
                to <AddrList list={email.to} me={me} onContact={onContact} />
                {!!email.cc?.length && <>, cc <AddrList list={email.cc} me={me} onContact={onContact} /></>}
              </div>
            : <div className="muted small ellipsis">{previewWithoutQuote(email.preview) || email.preview}</div>}
        </div>
        <time className="muted small" dateTime={email.receivedAt}
          title={new Date(email.receivedAt).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' })}>
          {messageDate(email.receivedAt)}
        </time>
      </header>

      {open && (
        <>
          {(sec.authFailed || sec.spoofsInternalName) && (
            <Notice kind="error" icon="shield" className="message-notice">
              <b>Be careful with this message.</b>{' '}
              {sec.authFailed && 'It failed our sender checks and may not be from who it claims. '}
              {sec.spoofsInternalName && 'The sender uses a company name but writes from an outside address. '}
              Don't open links or attachments, or reply with passwords or payment details.
            </Notice>
          )}
          {sec.spam && !sec.authFailed && <Notice kind="warn" icon="spam" className="message-notice">The spam filter flagged this message.</Notice>}
          {blocked && !allowRemote && (
            <Notice kind="info" icon="eyeOff" className="message-notice"
              action={<button className="btn ghost small-btn" onClick={() => setAllowRemote(true)}>Show images</button>}>
              Remote images are hidden to protect your privacy.
            </Notice>
          )}

          <div className="body">
            {html
              ? <HtmlFrame html={html} allowRemote={allowRemote} cidUrls={cidUrls} onBlocked={onBlocked} />
              : <pre className="plain">{textOf(email)}</pre>}
          </div>

          {email.attachments.filter((a) => !a.cid || a.disposition === 'attachment').length > 0 && (
            <ul className="attachments">
              {email.attachments.filter((a) => a.blobId && (!a.cid || a.disposition === 'attachment')).map((a) => (
                <li key={a.blobId}>
                  <a href={links[a.blobId!]} download={a.name ?? 'attachment'} rel="noopener">
                    <Icon name="clip" size={15} /> {a.name ?? 'attachment'} <span className="muted small">{fmtSize(a.size)}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}

          <div className="message-actions">
            <button className="btn ghost" onClick={() => onReply(false)}><Icon name="reply" /> Reply</button>
            {(email.to?.length ?? 0) + (email.cc?.length ?? 0) > 1 && <button className="btn ghost" onClick={() => onReply(true)}><Icon name="reply" /> Reply all</button>}
            <button className="btn ghost" onClick={onForward}><Icon name="forward" /> Forward</button>
          </div>
        </>
      )}
    </article>
  )
}

/** A clickable address: opens the contact card instead of folding the message. */
function Addr({ address, onContact, children }: { address: EmailAddress; onContact: (a: EmailAddress, anchor: HTMLElement) => void; children: ReactNode }) {
  return (
    <button type="button" className="person" aria-haspopup="dialog"
      onClick={(e) => { e.stopPropagation(); onContact(address, e.currentTarget) }}>
      {children}
    </button>
  )
}

function AddrList({ list, me, onContact }: { list?: EmailAddress[] | null; me: Me; onContact: (a: EmailAddress, anchor: HTMLElement) => void }) {
  const mine = new Set(me.addresses.map((a) => a.toLowerCase()))
  return (list ?? []).map((a, i) => (
    <span key={`${a.email}-${i}`}>
      {i > 0 && ', '}
      <Addr address={a} onContact={onContact}>{mine.has(a.email.toLowerCase()) ? 'me' : displayName(a)}</Addr>
    </span>
  ))
}

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
