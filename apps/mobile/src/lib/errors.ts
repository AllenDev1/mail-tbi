import { ApiError } from '@tbi/jmap'

export const COMPANY_NAMES = ['The Brilliant Ideas', 'Brilliant Ideas']

/**
 * A server answer carries its own message; anything else thrown by fetch means the
 * server was not reached (offline, DNS, TLS), which the raw text explains poorly.
 */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof TypeError || /fetch failed|network request failed|unable to resolve|offline/i.test(String(e))) {
    return "Can't reach the mail server. Check your internet connection and try again."
  }
  return e instanceof Error ? e.message : String(e)
}
