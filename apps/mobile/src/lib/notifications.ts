import { useEffect } from 'react'
import { Platform } from 'react-native'
import { useRouter } from 'expo-router'
import * as Notifications from 'expo-notifications'
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { activeId, api, apiFor, listAccounts, pushOffKey } from './api'

/**
 * Push notifications of new mail. The phone's native token (APNs or FCM) is
 * registered with this app session; the server watches the inbox and sends
 * straight to Apple or Google. Signing out ends the session, and with it the
 * notifications.
 *
 * A phone signed in to several accounts registers with each account's session,
 * naming the account by this phone's own id for it. Notifications carry that id
 * back, so a tap opens the account the mail arrived in. Each account has its own
 * on/off switch here.
 */

/** The Android channel the server sends to (backend/internal/push: androidChannel). */
const CHANNEL = 'mail'

export type PushState =
  | 'on'
  | 'off' // turned off on this phone
  | 'denied' // blocked in the phone's settings
  | 'unavailable' // this build or this server cannot send them yet
  | 'unsupported' // not a phone

function accountOf(n: Notifications.Notification): string | undefined {
  const id = n.request.content.data?.account
  return typeof id === 'string' && id ? id : undefined
}

/** Mail for an account other than the one on screen. */
function forOtherAccount(n: Notifications.Notification): boolean {
  const id = accountOf(n)
  return !!id && id !== activeId()
}

// While the app is open, new mail for the account on screen shows up in the list instead
// of as a banner. Mail for another account on the phone still gets its banner.
Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    const show = forOtherAccount(n)
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: false, shouldSetBadge: false }
  },
})

const isPhone = Platform.OS === 'ios' || Platform.OS === 'android'

function granted(p: Notifications.NotificationPermissionsStatus) {
  const s = p.ios?.status
  if (s !== undefined) {
    return s === IosAuthorizationStatus.AUTHORIZED ||
      s === IosAuthorizationStatus.PROVISIONAL ||
      s === IosAuthorizationStatus.EPHEMERAL
  }
  return p.granted
}

// Android 13 and later need the channel before a token can be had.
async function ensureChannel() {
  if (Platform.OS !== 'android') return
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: 'New mail',
    importance: AndroidImportance.HIGH,
    lightColor: '#F5836B',
    showBadge: true,
  })
}

const platform = Platform.OS as 'ios' | 'android'

async function register(id: string, token: string): Promise<PushState> {
  const r = await apiFor(id).registerPush(token, platform, id)
  return r.enabled ? 'on' : 'unavailable'
}

/** Registers the phone with every account on it that has not turned notifications off. */
async function registerAll(token: string) {
  await Promise.all(listAccounts().map(async (a) => {
    if (await SecureStore.getItemAsync(pushOffKey(a.id))) return
    await register(a.id, token).catch(() => { /* offline: tried again next start */ })
  }))
}

/** The phone's push token, once notifications are allowed. With ask, shows the system prompt if not answered yet. */
async function deviceToken(ask: boolean): Promise<{ token: string } | { state: PushState }> {
  if (!isPhone) return { state: 'unsupported' }
  await ensureChannel()
  let perm = await Notifications.getPermissionsAsync()
  if (!granted(perm) && ask && perm.canAskAgain) {
    perm = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })
  }
  if (!granted(perm)) return { state: 'denied' }
  try {
    // Fails on Android builds made without google-services.json, and on some simulators.
    return { token: (await Notifications.getDevicePushTokenAsync()).data as string }
  } catch {
    return { state: 'unavailable' }
  }
}

/**
 * Turns notifications on for the active account on this phone. With ask, shows
 * the system prompt if the person has not answered it yet.
 */
export async function enablePush(ask: boolean): Promise<PushState> {
  const id = activeId()
  if (!id) return 'off'
  const d = await deviceToken(ask)
  if ('state' in d) return d.state
  const state = await register(id, d.token)
  if (state === 'on') await SecureStore.deleteItemAsync(pushOffKey(id))
  return state
}

/** Turns notifications off for the active account on this phone; other accounts keep theirs. */
export async function disablePush(): Promise<void> {
  const id = activeId()
  if (!id) return
  await SecureStore.setItemAsync(pushOffKey(id), '1')
  await api.unregisterPush()
}

export type PushPreview = 'none' | 'sender' | 'subject'

/** What the Notifications setting shows, without prompting. */
export async function pushState(): Promise<{ state: PushState; preview: PushPreview }> {
  if (!isPhone) return { state: 'unsupported', preview: 'none' }
  const id = activeId()
  const [status, perm, off] = await Promise.all([
    api.pushStatus(),
    Notifications.getPermissionsAsync(),
    id ? SecureStore.getItemAsync(pushOffKey(id)) : Promise.resolve('1'),
  ])
  const preview = status.preview
  if (!status[Platform.OS as 'ios' | 'android']) return { state: 'unavailable', preview }
  if (!granted(perm)) return { state: 'denied', preview }
  if (off || !status.registered) return { state: 'off', preview }
  return { state: 'on', preview }
}

function threadOf(n: Notifications.Notification): string | undefined {
  const id = n.request.content.data?.threadId
  return typeof id === 'string' && id ? id : undefined
}

// A tapped notification for another account: the conversation opens once that account is on screen.
let openAfterSwitch: { account: string; thread?: string } | undefined

/**
 * For the signed-in app: registers the phone with each account (asking once),
 * keeps the token current, refreshes the list when mail arrives while open, and
 * opens the conversation when a notification is tapped, switching to its
 * account first when it is for another one.
 */
export function usePushNotifications(refresh: () => void, switchAccount: (id: string) => Promise<void>) {
  const router = useRouter()
  const response = Notifications.useLastNotificationResponse()

  useEffect(() => {
    if (!isPhone) return
    let live = true
    void (async () => {
      const id = activeId()
      // Ask only for an account that has not turned them off; once allowed, register them all.
      const ask = !!id && !(await SecureStore.getItemAsync(pushOffKey(id)))
      try {
        const d = await deviceToken(ask)
        if (live && 'token' in d) await registerAll(d.token)
      } catch { /* offline or not set up: the setting shows why */ }
    })()
    const tokens = Notifications.addPushTokenListener((t) => {
      if (live) void registerAll(t.data as string)
    })
    const received = Notifications.addNotificationReceivedListener((n) => { if (!forOtherAccount(n)) refresh() })
    return () => { live = false; tokens.remove(); received.remove() }
  }, [refresh])

  // Opens the conversation a notification for another account asked for, after the switch.
  useEffect(() => {
    const next = openAfterSwitch
    openAfterSwitch = undefined
    // Only in the account it was for: a switch that failed may have landed somewhere else.
    if (next?.thread && next.account === activeId()) router.push({ pathname: '/thread/[id]', params: { id: next.thread, box: '' } })
  }, [router])

  useEffect(() => {
    if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return
    // Handled once: the hook keeps returning it, even after signing out and in again.
    Notifications.clearLastNotificationResponse()
    const thread = threadOf(response.notification)
    const account = accountOf(response.notification)
    if (account && account !== activeId() && listAccounts().some((a) => a.id === account)) {
      openAfterSwitch = { account, thread }
      switchAccount(account).catch(() => { openAfterSwitch = undefined })
      return
    }
    refresh()
    if (thread) router.push({ pathname: '/thread/[id]', params: { id: thread, box: '' } })
  }, [response, refresh, router, switchAccount])
}
