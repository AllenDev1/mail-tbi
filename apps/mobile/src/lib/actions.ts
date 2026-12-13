import type { Id, Invocation, Mailbox } from '@tbi/jmap'
import { mail } from './api'

/** Every message of these conversations, with the mailboxes each one is in. */
async function threadEmails(threadIds: Id[]): Promise<{ id: Id; mailboxIds: Record<Id, boolean> }[]> {
  const s = await mail.getSession()
  const accountId = s.primaryAccounts['urn:ietf:params:jmap:mail']
  const r = await mail.call([
    ['Thread/get', { accountId, ids: threadIds }, 't'],
    ['Email/get', { accountId, '#ids': { resultOf: 't', name: 'Thread/get', path: '/list/*/emailIds' }, properties: ['id', 'mailboxIds'] }, 'g'],
  ])
  const g = r.find((x: Invocation) => x[2] === 'g')
  return (g?.[1] as { list: { id: Id; mailboxIds: Record<Id, boolean> }[] } | undefined)?.list ?? []
}

async function ids(threadIds: Id[]) {
  return (await threadEmails(threadIds)).map((e) => e.id)
}

/**
 * Conversation actions. Archive and "Move to Inbox" move only the messages in the
 * mailbox being looked at, so replies you sent stay in Sent.
 */
export const threadActions = {
  async archive(threadIds: Id[], from?: Mailbox) {
    const inbox = from ?? (await mail.mailboxByRole('inbox'))
    const list = await threadEmails(threadIds)
    const here = inbox ? list.filter((e) => e.mailboxIds[inbox.id]).map((e) => e.id) : []
    await mail.archive(here.length ? here : list.map((e) => e.id))
  },
  async moveToInbox(threadIds: Id[], from: Mailbox) {
    const inbox = await mail.mailboxByRole('inbox')
    if (!inbox) throw new Error('no Inbox')
    const here = (await threadEmails(threadIds)).filter((e) => e.mailboxIds[from.id]).map((e) => e.id)
    await mail.move(here, inbox.id, from.id)
  },
  trash: async (threadIds: Id[]) => mail.trash(await ids(threadIds)),
  destroy: async (threadIds: Id[]) => mail.destroy(await ids(threadIds)),
  reportSpam: async (threadIds: Id[]) => mail.reportSpam(await ids(threadIds)),
  notSpam: async (threadIds: Id[]) => mail.notSpam(await ids(threadIds)),
  setSeen: async (threadIds: Id[], seen: boolean) => mail.setSeen(await ids(threadIds), seen),
}
