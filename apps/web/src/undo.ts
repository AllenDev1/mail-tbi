import { mail } from './lib'

/** A note after moving mail: what happened, how to take it back, and where the mail went. */
export interface ActionNotice {
  text: string
  undo?: () => Promise<void>
  /** Folder to open with "View" (a sidebar key such as 'trash'). */
  view?: string
}

export type Notify = (n: ActionNotice) => void

/** Runs a change to these messages and returns how to put them back as they were. */
export async function undoable(ids: string[], run: () => Promise<void>): Promise<() => Promise<void>> {
  const before = await mail.snapshot(ids)
  await run()
  return () => mail.restore(before)
}

/** "Conversation" or "3 conversations". */
export function conversations(n: number) {
  return n === 1 ? 'Conversation' : `${n} conversations`
}
