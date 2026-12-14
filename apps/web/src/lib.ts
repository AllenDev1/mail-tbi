import { useEffect, useState } from 'react'
import { JmapClient, TbiApi, type Transport } from '@tbi/jmap'

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

const transport: Transport = {
  baseUrl: '',
  credentials: 'same-origin',
  // Required by the API on cookie-authenticated writes (CSRF defence).
  headers: () => ({ 'X-TBI-Request': '1' }),
  onUnauthorized: () => onUnauthorized(),
}

/** Names outsiders might impersonate in a sender display name (phishing banner). */
export const COMPANY_NAMES = ['The Brilliant Ideas', 'Brilliant Ideas']

export const api = new TbiApi(transport)
export const mail = new JmapClient(transport)

// ------------------------------------------------------------ hash routing
// #/mail/<mailbox>            mailbox (role name such as "inbox", or mailbox id)
// #/mail/<mailbox>/<thread>   conversation
// #/search/<query>[/<thread>]
// #/admin/<tab>
// #/account[/<tab>]          account security

export type Route =
  | { view: 'mail'; mailbox: string; thread?: string }
  | { view: 'search'; query: string; thread?: string }
  | { view: 'admin'; tab: string }
  | { view: 'account'; tab?: string }

export function parseRoute(hash: string): Route {
  const [, view, a, b] = hash.replace(/^#/, '').split('/').map((s) => (s ? decodeURIComponent(s) : s))
  if (view === 'admin') return { view: 'admin', tab: a || 'users' }
  if (view === 'account') return { view: 'account', tab: a || undefined }
  if (view === 'search' && a) return { view: 'search', query: a, thread: b || undefined }
  return { view: 'mail', mailbox: (view === 'mail' && a) || 'inbox', thread: (view === 'mail' && b) || undefined }
}

export function href(r: Route): string {
  const e = encodeURIComponent
  if (r.view === 'admin') return `#/admin/${e(r.tab)}`
  if (r.view === 'account') return r.tab ? `#/account/${e(r.tab)}` : '#/account'
  if (r.view === 'search') return `#/search/${e(r.query)}${r.thread ? `/${e(r.thread)}` : ''}`
  return `#/mail/${e(r.mailbox)}${r.thread ? `/${e(r.thread)}` : ''}`
}

export function navigate(r: Route) {
  window.location.hash = href(r)
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash))
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}

// What the browser or server says when it has nothing better: HTTP reason phrases and the like.
const BARE_STATUS = new Set([
  '', 'bad request', 'unauthorized', 'forbidden', 'not found', 'method not allowed', 'conflict',
  'payload too large', 'request entity too large', 'too many requests', 'internal server error',
  'bad gateway', 'service unavailable', 'gateway timeout', 'mail server unavailable',
])

/**
 * An error in words a person can act on. Messages the API wrote for people are kept (made into a
 * sentence); HTTP reason phrases, network failures and mail-protocol details are replaced.
 */
export function errorText(e: unknown): string {
  const msg = (e instanceof Error ? e.message : String(e)).trim()
  const status = typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : 0

  // fetch() itself failed: offline, DNS, server down. Each browser words it differently.
  if (e instanceof TypeError && /fetch|network|load failed/i.test(msg)) {
    return "Can't reach the server. Check your connection and try again."
  }
  if (status === 413 || /^upload failed \(413\)/.test(msg)) return 'That is too large to send. Try a smaller file.'
  if (status === 429) return 'Too many tries. Wait a few minutes and try again.'
  // JMAP details ("JMAP invalidArguments: …", "Email/set: notFound — …", "missing response c1") mean nothing to people.
  if (/^(JMAP\b|[A-Z]\w*\/\w+: |missing response|upload failed)/.test(msg)) {
    return "The mail server couldn't do that. Try again in a moment."
  }
  if (BARE_STATUS.has(msg.toLowerCase())) {
    if (status === 401) return 'Your session has ended. Sign in again.'
    if (status === 403) return "You don't have access to this."
    if (status === 404) return "This isn't available right now. Try again later."
    if (status >= 500 || msg.toLowerCase() === 'mail server unavailable') {
      return 'Something went wrong on our side. Try again in a moment.'
    }
    return 'Something went wrong. Try again.'
  }
  return sentence(msg)
}

/** "invalid email or password" → "Invalid email or password." */
function sentence(s: string): string {
  if (!s) return 'Something went wrong. Try again.'
  const t = s[0].toUpperCase() + s.slice(1)
  return /[.!?…]$/.test(t) ? t : t + '.'
}

export function generatePassword(len = 16): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_!'
  const bytes = crypto.getRandomValues(new Uint8Array(len))
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}
