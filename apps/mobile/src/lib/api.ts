import * as SecureStore from 'expo-secure-store'
import Constants from 'expo-constants'
import { ApiError, JmapClient, TbiApi, type Me, type SignedIn, type Transport } from '@tbi/jmap'

/**
 * The mobile app talks to the same API as the web app, with a bearer token
 * kept in the device keychain/keystore (never in plain storage).
 * Override the server for development with EXPO_PUBLIC_API_URL.
 *
 * The phone can be signed in to several accounts at once. Each has its own
 * session token; one account is active, and `api` and `mail` act as it.
 */
export const API_URL: string =
  process.env.EXPO_PUBLIC_API_URL ??
  (Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ??
  'https://mail.thebrilliantideas.com'

/** An account signed in on this phone. The token stays in the secure store, under its own key. */
export interface StoredAccount {
  /** This phone's own name for the account: random, never the address. Also sent with push registrations. */
  id: string
  login: string
  displayName: string
}

const ACCOUNTS_KEY = 'tbi.accounts' // StoredAccount[] as JSON, in the order they were added
const ACTIVE_KEY = 'tbi.active'
const tokenKey = (id: string) => `tbi.session.${id}`
/** Set when the person turned notifications off for this account on this phone; cleared on sign-out. */
export const pushOffKey = (id: string) => `tbi.push.off.${id}`
// Before several accounts: one token and one notifications switch.
const LEGACY_TOKEN_KEY = 'tbi.session'
const LEGACY_PUSH_OFF_KEY = 'tbi.push.off'

let accounts: StoredAccount[] = []
const tokens = new Map<string, string>()
let active: string | null = null
let onEnded: (id: string, wasActive: boolean) => void = () => {}

/** Called when the server ended an account's session (expired, signed out everywhere, password changed). */
export function setAccountEndedHandler(fn: (id: string, wasActive: boolean) => void) {
  onEnded = fn
}

function bearer(id: string | null): Record<string, string> {
  const t = id ? tokens.get(id) : undefined
  return t ? { Authorization: `Bearer ${t}` } : {}
}

/** The bearer header of the active account, for requests made outside the shared client (file downloads and uploads). */
export function authHeaders(): Record<string, string> {
  return bearer(active)
}

const transport: Transport = {
  baseUrl: API_URL,
  headers: authHeaders,
  // A 401 may answer a request sent just before a switch, so ask again as the
  // account that is active now before treating it as signed out.
  onUnauthorized: () => {
    if (active) apiFor(active).me().catch(() => {})
  },
}

/** The active account. */
export const api = new TbiApi(transport)
export const mail = new JmapClient(transport)

/** Sign-in requests carry no session, and a wrong password must not end the active one. */
const anonymous = new TbiApi({ baseUrl: API_URL, headers: () => ({}) })

/** The API as one particular account, active or not. A 401 signs that account out of the phone. */
export function apiFor(id: string): TbiApi {
  const token = tokens.get(id)
  return new TbiApi({
    baseUrl: API_URL,
    headers: (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
    onUnauthorized: () => {
      // Only if this is still the account's session: signing in again replaces it.
      if (!token || tokens.get(id) !== token) return
      void forget(id).then((was) => { if (was !== undefined) onEnded(id, was) })
    },
  })
}

/** Ends one session on the server, whatever the answer: it may have ended already. */
async function logout(token: string | undefined) {
  if (!token) return
  await new TbiApi({ baseUrl: API_URL, headers: () => ({ Authorization: `Bearer ${token}` }) }).logout().catch(() => {})
}

export function listAccounts(): StoredAccount[] {
  return accounts.slice()
}

export function activeId(): string | null {
  return active
}

function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

async function save() {
  await SecureStore.setItemAsync(ACCOUNTS_KEY, JSON.stringify(accounts))
  if (active) await SecureStore.setItemAsync(ACTIVE_KEY, active)
  else await SecureStore.deleteItemAsync(ACTIVE_KEY)
}

/** Reads the accounts on this phone. Returns the active one's id, or null when signed out. */
export async function loadAccounts(): Promise<string | null> {
  let list: StoredAccount[] = []
  try {
    list = JSON.parse((await SecureStore.getItemAsync(ACCOUNTS_KEY)) ?? '[]') as StoredAccount[]
  } catch {
    list = []
  }
  // From before several accounts: move the one session into the list.
  const legacy = await SecureStore.getItemAsync(LEGACY_TOKEN_KEY)
  if (legacy) {
    const id = newId()
    await SecureStore.setItemAsync(tokenKey(id), legacy)
    if (await SecureStore.getItemAsync(LEGACY_PUSH_OFF_KEY)) await SecureStore.setItemAsync(pushOffKey(id), '1')
    list.push({ id, login: '', displayName: '' }) // filled in by the first /me
    await SecureStore.setItemAsync(ACTIVE_KEY, id)
    await SecureStore.deleteItemAsync(LEGACY_TOKEN_KEY)
    await SecureStore.deleteItemAsync(LEGACY_PUSH_OFF_KEY)
  }
  accounts = []
  tokens.clear()
  for (const a of list) {
    const t = await SecureStore.getItemAsync(tokenKey(a.id))
    if (t) {
      accounts.push(a)
      tokens.set(a.id, t)
    }
  }
  const stored = await SecureStore.getItemAsync(ACTIVE_KEY)
  active = accounts.find((a) => a.id === stored)?.id ?? accounts[0]?.id ?? null
  await save()
  return active
}

/** Keeps the name and address shown for an account current. */
export async function remember(id: string, me: Me) {
  const a = accounts.find((x) => x.id === id)
  if (!a || (a.login === me.login && a.displayName === me.displayName)) return
  a.login = me.login
  a.displayName = me.displayName
  await save()
}

/**
 * Step 1 of sign-in. Returns the new session, or a challenge when the account
 * uses two-step sign-in: pass it with the authenticator code to verifySignIn.
 * Nothing is kept until addAccount.
 */
export async function signIn(email: string, password: string): Promise<{ signedIn: SignedIn } | { challenge: string }> {
  const r = await anonymous.login(email, password, 'mobile')
  if (r.twoFactorRequired) return { challenge: r.challenge }
  return { signedIn: r }
}

export function verifySignIn(challenge: string, code: string): Promise<SignedIn> {
  return anonymous.loginVerify(challenge, code)
}

/**
 * Keeps a new session and makes its account the active one. Signing in again
 * to an account already on the phone replaces its old session.
 */
export async function addAccount(r: SignedIn): Promise<string> {
  if (!r.token) throw new Error('Server did not issue a session')
  const login = r.user.login.toLowerCase()
  let a = accounts.find((x) => x.login.toLowerCase() === login)
  if (a) {
    // The old session goes; its phone registration goes with it on the server.
    await logout(tokens.get(a.id))
  } else {
    a = { id: newId(), login: r.user.login, displayName: r.user.displayName }
    accounts.push(a)
  }
  a.login = r.user.login
  a.displayName = r.user.displayName
  tokens.set(a.id, r.token)
  await SecureStore.setItemAsync(tokenKey(a.id), r.token)
  active = a.id
  mail.reset()
  await save()
  return a.id
}

/** Makes another account active and returns who it is. The previous account stays active if this fails. */
export async function activate(id: string): Promise<Me> {
  if (!tokens.has(id)) throw new Error('That account is no longer signed in on this phone')
  const before = active
  active = id
  mail.reset()
  try {
    const me = await api.me()
    await save()
    void remember(id, me)
    return me
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401) && before && tokens.has(before)) {
      active = before
      mail.reset()
    }
    throw e
  }
}

/** Drops an account from this phone. Returns whether it was the active one, or undefined if it was not here. */
async function forget(id: string): Promise<boolean | undefined> {
  if (!tokens.has(id)) return undefined
  const wasActive = active === id
  accounts = accounts.filter((a) => a.id !== id)
  tokens.delete(id)
  if (wasActive) {
    active = null
    mail.reset()
  }
  await SecureStore.deleteItemAsync(tokenKey(id))
  await SecureStore.deleteItemAsync(pushOffKey(id))
  await save()
  return wasActive
}

/**
 * Signs the active account out of this phone; other accounts stay signed in.
 * Pass remote=false when the server already ended the session.
 * Returns the account to switch to, or null when none is left.
 */
export async function signOut(remote = true): Promise<string | null> {
  const id = active
  if (!id) return null
  // The server forgets this phone's notifications together with the session.
  if (remote) await logout(tokens.get(id))
  await forget(id)
  return accounts[0]?.id ?? null
}
