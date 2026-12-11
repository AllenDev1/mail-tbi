/**
 * How the apps reach the TBI API.
 * - Web: same origin, session cookie, plus the X-TBI-Request header the API requires on writes.
 * - Mobile: absolute base URL and a bearer token kept in the device's secure store.
 */
export interface Transport {
  baseUrl: string
  headers: () => Record<string, string>
  credentials?: 'include' | 'same-origin' | 'omit'
  /** Called when the API answers 401, e.g. to show the sign-in screen. */
  onUnauthorized?: () => void
}

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function request<T>(t: Transport, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(t.baseUrl + path, {
    method,
    credentials: t.credentials,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...t.headers(),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) t.onUnauthorized?.()
  if (!res.ok) {
    let msg = res.statusText
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, msg)
  }
  if (res.status === 204 || res.headers.get('Content-Length') === '0') return undefined as T
  const text = await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}
