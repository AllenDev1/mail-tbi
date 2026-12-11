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
// #/account                  account security

export type Route =
  | { view: 'mail'; mailbox: string; thread?: string }
  | { view: 'search'; query: string; thread?: string }
  | { view: 'admin'; tab: string }
  | { view: 'account' }

export function parseRoute(hash: string): Route {
  const [, view, a, b] = hash.replace(/^#/, '').split('/').map((s) => (s ? decodeURIComponent(s) : s))
  if (view === 'admin') return { view: 'admin', tab: a || 'users' }
  if (view === 'account') return { view: 'account' }
  if (view === 'search' && a) return { view: 'search', query: a, thread: b || undefined }
  return { view: 'mail', mailbox: (view === 'mail' && a) || 'inbox', thread: (view === 'mail' && b) || undefined }
}

export function href(r: Route): string {
  const e = encodeURIComponent
  if (r.view === 'admin') return `#/admin/${e(r.tab)}`
  if (r.view === 'account') return '#/account'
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

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function generatePassword(len = 16): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_!'
  const bytes = crypto.getRandomValues(new Uint8Array(len))
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}
