import * as SecureStore from 'expo-secure-store'
import Constants from 'expo-constants'
import { JmapClient, TbiApi, type Me, type SignedIn, type Transport } from '@tbi/jmap'

/**
 * The mobile app talks to the same API as the web app, with a bearer token
 * kept in the device keychain/keystore (never in plain storage).
 * Override the server for development with EXPO_PUBLIC_API_URL.
 */
export const API_URL: string =
  process.env.EXPO_PUBLIC_API_URL ??
  (Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ??
  'https://mail.thebrilliantideas.com'

const TOKEN_KEY = 'tbi.session'
/** Set when the person turned notifications off on this phone; cleared on sign-out. */
export const PUSH_OFF_KEY = 'tbi.push.off'
let token: string | null = null
let onUnauthorized: () => void = () => {}

export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

/** The bearer header, for requests made outside the shared client (file downloads and uploads). */
export function authHeaders(): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {}
}

const transport: Transport = {
  baseUrl: API_URL,
  headers: authHeaders,
  onUnauthorized: () => onUnauthorized(),
}

export const api = new TbiApi(transport)
export const mail = new JmapClient(transport)

export async function loadToken(): Promise<boolean> {
  token = await SecureStore.getItemAsync(TOKEN_KEY)
  return !!token
}

/**
 * Step 1 of sign-in. Returns the user, or a challenge when the account uses
 * two-step sign-in: pass it with the authenticator code to verifySignIn.
 */
export async function signIn(email: string, password: string): Promise<{ user: Me } | { challenge: string }> {
  const r = await api.login(email, password, 'mobile')
  if (r.twoFactorRequired) return { challenge: r.challenge }
  return { user: await keep(r) }
}

export async function verifySignIn(challenge: string, code: string): Promise<Me> {
  return keep(await api.loginVerify(challenge, code))
}

async function keep(r: SignedIn): Promise<Me> {
  if (!r.token) throw new Error('Server did not issue a session')
  token = r.token
  await SecureStore.setItemAsync(TOKEN_KEY, r.token)
  return r.user
}

/** Forgets the session on this device. Pass remote=false when the server already ended it. */
export async function signOut(remote = true) {
  if (remote) {
    try {
      await api.logout()
    } catch {
      /* already invalid */
    }
  }
  // The server forgets this phone's notifications together with the session.
  token = null
  mail.reset()
  await SecureStore.deleteItemAsync(TOKEN_KEY)
  await SecureStore.deleteItemAsync(PUSH_OFF_KEY)
}
