import * as SecureStore from 'expo-secure-store'
import Constants from 'expo-constants'
import { JmapClient, TbiApi, type Transport } from '@tbi/jmap'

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
let token: string | null = null
let onUnauthorized: () => void = () => {}

export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

const transport: Transport = {
  baseUrl: API_URL,
  headers: (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
  onUnauthorized: () => onUnauthorized(),
}

export const api = new TbiApi(transport)
export const mail = new JmapClient(transport)

export async function loadToken(): Promise<boolean> {
  token = await SecureStore.getItemAsync(TOKEN_KEY)
  return !!token
}

export async function signIn(email: string, password: string) {
  const r = await api.login(email, password, 'mobile')
  if (!r.token) throw new Error('Server did not issue a session')
  token = r.token
  await SecureStore.setItemAsync(TOKEN_KEY, r.token)
  return r.user
}

export async function signOut() {
  try {
    await api.logout()
  } catch {
    /* already invalid */
  }
  token = null
  mail.reset()
  await SecureStore.deleteItemAsync(TOKEN_KEY)
}
