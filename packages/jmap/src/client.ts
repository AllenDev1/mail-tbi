import { ApiError, request, type Transport } from './transport'
import type {
  Draft, Email, EmailPlacement, EmailSummary, Id, Identity, Invocation, JmapResponse, Mailbox, MailboxRole, Session,
} from './types'
import { explainDelivery, type DeliveryFailure } from './delivery'

const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission']

export const SUMMARY_PROPS = [
  'id', 'threadId', 'mailboxIds', 'keywords', 'from', 'to', 'subject', 'receivedAt', 'preview', 'hasAttachment', 'size',
] as const

export const FULL_PROPS = [
  ...SUMMARY_PROPS, 'cc', 'bcc', 'replyTo', 'sentAt', 'messageId', 'inReplyTo', 'references',
  'textBody', 'htmlBody', 'attachments', 'bodyValues',
  'header:Authentication-Results:asText', 'header:X-Spam-Status:asText',
] as const

export interface QueryResult {
  emails: EmailSummary[]
  total: number
  position: number
}

/**
 * Minimal JMAP client for the signed-in user's own account. All traffic goes
 * through the TBI API proxy, never to the mail server directly.
 */
export class JmapClient {
  private session?: Session
  private accountId?: Id
  private mailboxCache?: Mailbox[]

  private readonly t: Transport
  constructor(t: Transport) {
    this.t = t
  }

  /** Session URLs come back root-relative; make them absolute for non-browser clients. */
  private abs(url: string): string {
    return url.startsWith('/') ? this.t.baseUrl + url : url
  }

  async getSession(force = false): Promise<Session> {
    if (!this.session || force) {
      const s = await request<Session>(this.t, 'GET', '/api/jmap/session')
      this.session = { ...s, apiUrl: this.abs(s.apiUrl), downloadUrl: this.abs(s.downloadUrl), uploadUrl: this.abs(s.uploadUrl), eventSourceUrl: this.abs(s.eventSourceUrl) }
      this.accountId = this.session.primaryAccounts['urn:ietf:params:jmap:mail']
    }
    return this.session
  }

  reset() {
    this.session = undefined
    this.accountId = undefined
    this.mailboxCache = undefined
  }

  private async account(): Promise<Id> {
    await this.getSession()
    return this.accountId!
  }

  /** Sends one JMAP request; throws if any method returned an error. */
  async call(calls: Invocation[]): Promise<Invocation[]> {
    const s = await this.getSession()
    const res = await fetch(s.apiUrl, {
      method: 'POST',
      credentials: this.t.credentials,
      headers: { 'Content-Type': 'application/json', ...this.t.headers() },
      body: JSON.stringify({ using: USING, methodCalls: calls }),
    })
    if (res.status === 401) this.t.onUnauthorized?.()
    if (!res.ok) throw new ApiError(res.status, `JMAP request failed (${res.status})`)
    const body = (await res.json()) as JmapResponse
    for (const [name, args] of body.methodResponses) {
      if (name === 'error') throw new ApiError(400, `JMAP ${String(args.type)}: ${String(args.description ?? '')}`)
      const notDone = (args.notCreated ?? args.notUpdated ?? args.notDestroyed) as Record<string, { type: string; description?: string }> | undefined
      if (notDone && Object.keys(notDone).length) {
        const first = Object.values(notDone)[0]
        throw new ApiError(400, `${name}: ${first.type}${first.description ? ` — ${first.description}` : ''}`)
      }
    }
    return body.methodResponses
  }

  private static result<T>(responses: Invocation[], callId: string): T {
    const r = responses.find((x) => x[2] === callId)
    if (!r) throw new Error(`missing response ${callId}`)
    return r[1] as T
  }

  // ------------------------------------------------------------- mailboxes

  async mailboxes(force = false): Promise<Mailbox[]> {
    if (this.mailboxCache && !force) return this.mailboxCache
    const accountId = await this.account()
    const r = await this.call([['Mailbox/get', { accountId, ids: null }, 'm']])
    const list = JmapClient.result<{ list: Mailbox[] }>(r, 'm').list
    this.mailboxCache = list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    return this.mailboxCache
  }

  async mailboxByRole(role: Exclude<MailboxRole, null>): Promise<Mailbox | undefined> {
    return (await this.mailboxes()).find((m) => m.role === role)
  }

  /** Returns the mailbox with this role, creating it if the server has none (e.g. Archive). */
  async ensureMailbox(role: Exclude<MailboxRole, null>, name: string): Promise<Mailbox> {
    const existing = await this.mailboxByRole(role)
    if (existing) return existing
    const accountId = await this.account()
    await this.call([['Mailbox/set', { accountId, create: { n: { name, role, parentId: null } } }, 'c']])
    const created = (await this.mailboxes(true)).find((m) => m.role === role)
    if (!created) throw new Error(`could not create ${name}`)
    return created
  }

  // ---------------------------------------------------------------- emails

  /** One page of conversations (collapsed to their newest message), newest first. */
  async query(opts: { mailboxId?: Id; text?: string; position?: number; limit?: number; filter?: Record<string, unknown> }): Promise<QueryResult> {
    const accountId = await this.account()
    const filter: Record<string, unknown> = { ...(opts.filter ?? {}) }
    if (opts.mailboxId) filter.inMailbox = opts.mailboxId
    if (opts.text) filter.text = opts.text
    const r = await this.call([
      ['Email/query', {
        accountId, filter, sort: [{ property: 'receivedAt', isAscending: false }],
        collapseThreads: true, position: opts.position ?? 0, limit: opts.limit ?? 50, calculateTotal: true,
      }, 'q'],
      ['Email/get', {
        accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: SUMMARY_PROPS,
      }, 'g'],
    ])
    const q = JmapClient.result<{ total: number; position: number }>(r, 'q')
    const g = JmapClient.result<{ list: EmailSummary[] }>(r, 'g')
    return { emails: g.list, total: q.total, position: q.position }
  }

  /** Every message of a conversation, oldest first, with bodies. */
  async thread(threadId: Id): Promise<Email[]> {
    const accountId = await this.account()
    const r = await this.call([
      ['Thread/get', { accountId, ids: [threadId] }, 't'],
      ['Email/get', {
        accountId, '#ids': { resultOf: 't', name: 'Thread/get', path: '/list/*/emailIds' },
        properties: FULL_PROPS, fetchHTMLBodyValues: true, fetchTextBodyValues: true, maxBodyValueBytes: 2_000_000,
      }, 'g'],
    ])
    return JmapClient.result<{ list: Email[] }>(r, 'g').list
  }

  async threadEmailIds(threadIds: Id[]): Promise<Id[]> {
    const accountId = await this.account()
    const r = await this.call([['Thread/get', { accountId, ids: threadIds }, 't']])
    return JmapClient.result<{ list: { emailIds: Id[] }[] }>(r, 't').list.flatMap((t) => t.emailIds)
  }

  private async update(emailIds: Id[], patch: Record<string, unknown>) {
    if (!emailIds.length) return
    const accountId = await this.account()
    const update = Object.fromEntries(emailIds.map((id) => [id, patch]))
    await this.call([['Email/set', { accountId, update }, 'u']])
  }

  setSeen(ids: Id[], seen: boolean) {
    return this.update(ids, { 'keywords/$seen': seen ? true : null })
  }

  setFlagged(ids: Id[], flagged: boolean) {
    return this.update(ids, { 'keywords/$flagged': flagged ? true : null })
  }

  /** Moves messages out of `from` (or out of every mailbox when omitted) into `to`. */
  async move(ids: Id[], to: Id, from?: Id) {
    return this.update(ids, from ? { [`mailboxIds/${from}`]: null, [`mailboxIds/${to}`]: true } : { mailboxIds: { [to]: true } })
  }

  /** Where these messages are now and their flags, to pass to restore() for an undo. */
  async snapshot(ids: Id[]): Promise<EmailPlacement[]> {
    if (!ids.length) return []
    const accountId = await this.account()
    const r = await this.call([['Email/get', { accountId, ids, properties: ['mailboxIds', 'keywords'] }, 'g']])
    return JmapClient.result<{ list: EmailPlacement[] }>(r, 'g').list
  }

  /**
   * Puts messages back where a snapshot found them. Only the folders and the flags that
   * moves change (read, spam, not spam) are restored, so other changes made since stay.
   */
  async restore(before: EmailPlacement[]) {
    if (!before.length) return
    const accountId = await this.account()
    const update = Object.fromEntries(before.map((e) => [e.id, {
      mailboxIds: e.mailboxIds,
      ...Object.fromEntries(['$seen', '$junk', '$notjunk'].map((k) => [`keywords/${k}`, e.keywords[k] ? true : null])),
    }]))
    await this.call([['Email/set', { accountId, update }, 'u']])
  }

  async archive(ids: Id[]) {
    const box = await this.ensureMailbox('archive', 'Archive')
    return this.move(ids, box.id)
  }

  async trash(ids: Id[]) {
    const box = await this.mailboxByRole('trash')
    if (!box) throw new Error('no Trash mailbox')
    return this.move(ids, box.id)
  }

  /** Moves to Junk and sets $junk so Stalwart's Bayes filter learns from it. */
  async reportSpam(ids: Id[]) {
    const box = await this.mailboxByRole('junk')
    if (!box) throw new Error('no Junk mailbox')
    await this.update(ids, { mailboxIds: { [box.id]: true }, 'keywords/$junk': true, 'keywords/$notjunk': null })
  }

  /** Back to the Inbox, out of Archive or Trash. */
  async moveToInbox(ids: Id[]) {
    const inbox = await this.mailboxByRole('inbox')
    if (!inbox) throw new Error('no Inbox')
    return this.move(ids, inbox.id)
  }

  async notSpam(ids: Id[]) {
    const inbox = await this.mailboxByRole('inbox')
    if (!inbox) throw new Error('no Inbox')
    await this.update(ids, { mailboxIds: { [inbox.id]: true }, 'keywords/$notjunk': true, 'keywords/$junk': null })
  }

  async destroy(ids: Id[]) {
    const accountId = await this.account()
    await this.call([['Email/set', { accountId, destroy: ids }, 'd']])
  }

  // ---------------------------------------------------------------- sending

  async identities(): Promise<Identity[]> {
    const accountId = await this.account()
    const r = await this.call([['Identity/get', { accountId, ids: null }, 'i']])
    return JmapClient.result<{ list: Identity[] }>(r, 'i').list
  }

  /** Saves the draft, submits it, and moves it from Drafts to Sent in one round trip. */
  /**
   * Sends a message and files it in Sent. Resolves once the server accepted it.
   * Recipients the server could not deliver to right away (for example an
   * address on a company domain that does not exist) are returned in `failed`.
   * Remote deliveries still in progress are listed in `queued`; if one fails
   * later, the server sends a bounce message to the inbox.
   */
  async send(d: Draft): Promise<SendResult> {
    const accountId = await this.account()
    const [drafts, sent, ids] = await Promise.all([
      this.ensureMailbox('drafts', 'Drafts'), this.ensureMailbox('sent', 'Sent'), this.identities(),
    ])
    let identity = ids.find((i) => i.email.toLowerCase() === d.from.email.toLowerCase())
    if (!identity) {
      // First send from one of the account's other addresses (e.g. another company
      // domain): create an identity for it. The server rejects addresses the account does not own.
      const r = await this.call([['Identity/set', { accountId, create: { i: { name: d.from.name ?? '', email: d.from.email } } }, 'i']])
      const created = JmapClient.result<{ created?: Record<string, { id: Id }> }>(r, 'i').created?.i
      identity = created ? { id: created.id, name: d.from.name ?? '', email: d.from.email } as Identity : ids[0]
    }
    if (!identity) throw new Error('This account has no sending identity')

    const email: Record<string, unknown> = {
      mailboxIds: { [drafts.id]: true },
      keywords: { $draft: true, $seen: true },
      from: [{ name: d.from.name ?? identity.name, email: identity.email }],
      to: d.to,
      cc: d.cc?.length ? d.cc : undefined,
      bcc: d.bcc?.length ? d.bcc : undefined,
      subject: d.subject,
      inReplyTo: d.inReplyTo ?? undefined,
      references: d.references ?? undefined,
      bodyValues: d.html ? { body: { value: d.text }, html: { value: d.html } } : { body: { value: d.text } },
      textBody: [{ partId: 'body', type: 'text/plain' }],
      // With both text and HTML bodies the server builds a multipart/alternative message.
      htmlBody: d.html ? [{ partId: 'html', type: 'text/html' }] : undefined,
    }
    if (d.attachments?.length) {
      email.attachments = d.attachments.map((a) => ({ blobId: a.blobId, type: a.type, name: a.name, disposition: 'attachment' }))
    }
    const rcpt = [...d.to, ...(d.cc ?? []), ...(d.bcc ?? [])].map((a) => ({ email: a.email }))
    const r = await this.call([
      ['Email/set', { accountId, create: { draft: email } }, 'e'],
      ['EmailSubmission/set', {
        accountId,
        create: { sub: { identityId: identity.id, emailId: '#draft', envelope: { mailFrom: { email: identity.email }, rcptTo: rcpt } } },
        onSuccessUpdateEmail: {
          '#sub': { [`mailboxIds/${drafts.id}`]: null, [`mailboxIds/${sent.id}`]: true, 'keywords/$draft': null },
        },
      }, 's'],
    ])
    const subId = JmapClient.result<{ created?: Record<string, { id: Id }> }>(r, 's').created?.sub?.id
    return subId ? this.deliveryResult(accountId, subId, rcpt.map((x) => x.email)) : { failed: [], queued: [] }
  }

  /** Waits briefly for the server's first delivery attempt and reports failures. */
  private async deliveryResult(accountId: Id, subId: Id, recipients: string[], waitMs = 5000): Promise<SendResult> {
    const end = Date.now() + waitMs
    for (;;) {
      const r = await this.call([['EmailSubmission/get', { accountId, ids: [subId], properties: ['deliveryStatus'] }, 'g']])
      const status = JmapClient.result<{ list: { deliveryStatus?: Record<string, { delivered: string; smtpReply: string }> | null }[] }>(r, 'g')
        .list[0]?.deliveryStatus ?? {}
      const failed: SendResult['failed'] = []
      const queued: string[] = []
      for (const email of recipients) {
        const st = Object.entries(status).find(([k]) => k.toLowerCase() === email.toLowerCase())?.[1]
        if (st?.delivered === 'no') failed.push(explainDelivery(email, st.smtpReply))
        else if (!st || st.delivered === 'queued') queued.push(email)
      }
      if (!queued.length || Date.now() > end) return { failed, queued }
      await new Promise((res) => setTimeout(res, 500))
    }
  }

  // ------------------------------------------------------------ blobs & push

  async upload(data: Blob, type: string): Promise<{ blobId: Id; size: number; type: string }> {
    const s = await this.getSession()
    const accountId = await this.account()
    const res = await fetch(s.uploadUrl.replace('{accountId}', encodeURIComponent(accountId)), {
      method: 'POST', credentials: this.t.credentials,
      headers: { 'Content-Type': type || 'application/octet-stream', ...this.t.headers() },
      body: data,
    })
    if (!res.ok) throw new ApiError(res.status, `upload failed (${res.status})`)
    return res.json()
  }

  async downloadUrl(blobId: Id, name: string, type: string): Promise<string> {
    const s = await this.getSession()
    const accountId = await this.account()
    return s.downloadUrl
      .replace('{accountId}', encodeURIComponent(accountId))
      .replace('{blobId}', encodeURIComponent(blobId))
      .replace('{name}', encodeURIComponent(name || 'attachment'))
      .replace('{type}', encodeURIComponent(type || 'application/octet-stream'))
  }

  /** Push channel URL (Server-Sent Events) announcing any change to the account. */
  async eventSourceUrl(): Promise<string> {
    const s = await this.getSession()
    return s.eventSourceUrl
      .replace('{types}', '*')
      .replace('{closeafter}', 'no')
      .replace('{ping}', '60')
  }
}

export interface SendResult {
  /** Recipients the server refused: what happened and what to do, in plain words, plus the server's reply. */
  failed: DeliveryFailure[]
  /** Recipients still being delivered (remote servers); failures arrive later as bounce messages. */
  queued: string[]
}
