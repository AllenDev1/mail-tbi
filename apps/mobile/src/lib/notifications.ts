import { useEffect } from 'react'
import { Platform } from 'react-native'
import { useRouter } from 'expo-router'
import * as Notifications from 'expo-notifications'
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { api, PUSH_OFF_KEY } from './api'

/**
 * Push notifications of new mail. The phone's native token (APNs or FCM) is
 * registered with this app session; the server watches the inbox and sends
 * straight to Apple or Google. Signing out ends the session, and with it the
 * notifications.
 */

/** The Android channel the server sends to (backend/internal/push: androidChannel). */
const CHANNEL = 'mail'

export type PushState =
  | 'on'
  | 'off' // turned off on this phone
  | 'denied' // blocked in the phone's settings
  | 'unavailable' // this build or this server cannot send them yet
  | 'unsupported' // not a phone

// While the app is open, new mail shows up in the list instead of as a banner.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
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

async function register(token: string): Promise<PushState> {
  const r = await api.registerPush(token, Platform.OS as 'ios' | 'android')
  return r.enabled ? 'on' : 'unavailable'
}

/**
 * Turns notifications on for this phone. With ask, shows the system prompt if
 * the person has not answered it yet.
 */
export async function enablePush(ask: boolean): Promise<PushState> {
  if (!isPhone) return 'unsupported'
  await ensureChannel()
  let perm = await Notifications.getPermissionsAsync()
  if (!granted(perm) && ask && perm.canAskAgain) {
    perm = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })
  }
  if (!granted(perm)) return 'denied'
  let token: string
  try {
    // Fails on Android builds made without google-services.json, and on some simulators.
    token = (await Notifications.getDevicePushTokenAsync()).data as string
  } catch {
    return 'unavailable'
  }
  const state = await register(token)
  if (state === 'on') await SecureStore.deleteItemAsync(PUSH_OFF_KEY)
  return state
}

export async function disablePush(): Promise<void> {
  await SecureStore.setItemAsync(PUSH_OFF_KEY, '1')
  await api.unregisterPush()
}

export type PushPreview = 'none' | 'sender' | 'subject'

/** What the Notifications setting shows, without prompting. */
export async function pushState(): Promise<{ state: PushState; preview: PushPreview }> {
  if (!isPhone) return { state: 'unsupported', preview: 'none' }
  const [status, perm, off] = await Promise.all([
    api.pushStatus(),
    Notifications.getPermissionsAsync(),
    SecureStore.getItemAsync(PUSH_OFF_KEY),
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

/**
 * For the signed-in app: registers the phone (asking once), keeps the token
 * current, refreshes the list when mail arrives while open, and opens the
 * conversation when a notification is tapped.
 */
export function usePushNotifications(refresh: () => void) {
  const router = useRouter()
  const response = Notifications.useLastNotificationResponse()

  useEffect(() => {
    if (!isPhone) return
    let live = true
    void (async () => {
      if (await SecureStore.getItemAsync(PUSH_OFF_KEY)) return
      try { await enablePush(true) } catch { /* offline or not set up: the setting shows why */ }
    })()
    const tokens = Notifications.addPushTokenListener((t) => {
      void SecureStore.getItemAsync(PUSH_OFF_KEY).then((off) => {
        if (live && !off) register(t.data as string).catch(() => {})
      })
    })
    const received = Notifications.addNotificationReceivedListener(() => refresh())
    return () => { live = false; tokens.remove(); received.remove() }
  }, [refresh])

  useEffect(() => {
    if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return
    // Handled once: the hook keeps returning it, even after signing out and in again.
    Notifications.clearLastNotificationResponse()
    refresh()
    const id = threadOf(response.notification)
    if (id) router.push({ pathname: '/thread/[id]', params: { id, box: '' } })
  }, [response, refresh, router])
}
