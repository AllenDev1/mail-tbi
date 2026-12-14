import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { useRouter } from 'expo-router'
import * as Haptics from 'expo-haptics'
import type { Me } from '@tbi/jmap'
import { errorText } from './errors'
import { usePushNotifications } from './notifications'
import type { ComposeInit } from './message'

const POLL_MS = 60_000 // refresh while open; push notifications announce mail when closed
const UNDO_MS = 5_000

export interface Snack {
  id: number
  text: string
  /** Shown as a button; the pending action is dropped when pressed. */
  undo?: boolean
  error?: boolean
}

interface Pending {
  id: number
  threadIds: string[]
  run: () => Promise<void>
  timer: ReturnType<typeof setTimeout>
}

interface SessionValue {
  me: Me
  setMe: (me: Me) => void
  signOut: (remote?: boolean) => Promise<void>
  /** Bumps on pull-to-refresh, on return to the app, every minute and after any change. */
  tick: number
  refresh: () => void
  /** Opens the composer with this content. */
  compose: (init?: ComposeInit) => void
  /** Sets the composer's starting content without opening it, for a Link that navigates itself. */
  prepareCompose: (init?: ComposeInit) => void
  /** The starting content of the composer that is open (read in a state initializer). */
  composeInit: () => ComposeInit
  /**
   * Runs a change to conversations after an undo window: they disappear from the
   * list right away, and the change reaches the server only if not undone.
   */
  perform: (label: string, threadIds: string[], run: () => Promise<void>) => void
  /** Conversations waiting on a pending change, hidden from lists. */
  hidden: ReadonlySet<string>
  snack: Snack | null
  undo: () => void
  dismissSnack: () => void
  notify: (text: string, error?: boolean) => void
}

const Ctx = createContext<SessionValue | null>(null)

export function useSession(): SessionValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession outside SessionProvider')
  return v
}

export function SessionProvider({ me, setMe, signOut, children }: {
  me: Me; setMe: (me: Me) => void; signOut: (remote?: boolean) => Promise<void>; children: ReactNode
}) {
  const router = useRouter()
  const [tick, setTick] = useState(0)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [snack, setSnack] = useState<Snack | null>(null)
  const pending = useRef<Pending | null>(null)
  const composeInit = useRef<ComposeInit>({})
  const snackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const seq = useRef(0)

  const refresh = useCallback(() => setTick((t) => t + 1), [])
  usePushNotifications(refresh)

  const showSnack = useCallback((s: Omit<Snack, 'id'>, ms = UNDO_MS) => {
    const id = ++seq.current
    clearTimeout(snackTimer.current)
    setSnack({ ...s, id })
    snackTimer.current = setTimeout(() => setSnack((cur) => (cur?.id === id ? null : cur)), ms)
    return id
  }, [])

  const notify = useCallback((text: string, error = false) => {
    showSnack({ text, error }, error ? 6000 : 3000)
  }, [showSnack])

  const unhide = useCallback((ids: string[]) => {
    setHidden((h) => {
      const n = new Set(h)
      ids.forEach((i) => n.delete(i))
      return n
    })
  }, [])

  /** Sends the pending change to the server now. */
  const commit = useCallback(async () => {
    const p = pending.current
    if (!p) return
    pending.current = null
    clearTimeout(p.timer)
    try {
      await p.run()
    } catch (e) {
      notify(errorText(e), true)
    } finally {
      unhide(p.threadIds)
      refresh()
    }
  }, [notify, refresh, unhide])

  const perform = useCallback((label: string, threadIds: string[], run: () => Promise<void>) => {
    void commit() // one pending change at a time: an earlier one goes through now
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {})
    setHidden((h) => new Set([...h, ...threadIds]))
    const id = showSnack({ text: label, undo: true })
    pending.current = { id, threadIds, run, timer: setTimeout(() => { void commit() }, UNDO_MS) }
  }, [commit, showSnack])

  const undo = useCallback(() => {
    const p = pending.current
    if (!p) return
    pending.current = null
    clearTimeout(p.timer)
    unhide(p.threadIds)
    setSnack(null)
    Haptics.selectionAsync().catch(() => {})
  }, [unhide])

  const dismissSnack = useCallback(() => setSnack(null), [])

  // Leaving the app should not lose a change, and coming back should show new mail.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background' || st === 'inactive') void commit()
      if (st === 'active') refresh()
    })
    const timer = setInterval(() => { if (AppState.currentState === 'active') refresh() }, POLL_MS)
    return () => { sub.remove(); clearInterval(timer) }
  }, [commit, refresh])

  const prepareCompose = useCallback((init: ComposeInit = {}) => { composeInit.current = init }, [])
  const compose = useCallback((init: ComposeInit = {}) => {
    prepareCompose(init)
    router.push('/compose')
  }, [router, prepareCompose])

  // Not cleared on read: StrictMode runs state initializers twice in development.
  const getComposeInit = useCallback(() => composeInit.current, [])

  const value = useMemo<SessionValue>(() => ({
    me, setMe, signOut, tick, refresh, compose, prepareCompose, composeInit: getComposeInit, perform, hidden, snack, undo, dismissSnack, notify,
  }), [me, setMe, signOut, tick, refresh, compose, prepareCompose, getComposeInit, perform, hidden, snack, undo, dismissSnack, notify])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
