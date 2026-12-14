import { request, type Transport } from './transport'
import type { AdminDomain, AdminGroup, AdminUser, AppPassword, AuditEntry, CloudflareZones, DnsChange, DnsReport, LoginResult, MailServerSettings, Me, MxPreview, NewAppPassword, SignedIn } from './types'

/** Client for the TBI backend's own endpoints (sign-in and admin console). */
export class TbiApi {
  private readonly t: Transport
  constructor(t: Transport) {
    this.t = t
  }

  /** Step 1. With two-step sign-in on, returns a challenge for loginVerify instead of a session. */
  login(email: string, password: string, client: 'web' | 'mobile' = 'web') {
    return request<LoginResult>(this.t, 'POST', '/api/auth/login', { email, password, client })
  }
  /** Step 2: the authenticator code (or a recovery code) for a challenge from login. */
  loginVerify(challenge: string, code: string) {
    return request<SignedIn>(this.t, 'POST', '/api/auth/login/verify', { challenge, code })
  }
  changePassword(current: string, next: string) {
    return request<void>(this.t, 'POST', '/api/auth/password', { current, new: next })
  }
  twoFactorStatus() {
    return request<{ enabled: boolean; recoveryCodesLeft: number }>(this.t, 'GET', '/api/auth/2fa')
  }
  /** Starts setup (password required): returns the secret and an otpauth:// URI for a QR code. */
  twoFactorSetup(password: string) {
    return request<{ secret: string; uri: string }>(this.t, 'POST', '/api/auth/2fa/setup', { password })
  }
  /** Confirms setup with a first code; returns one-time recovery codes (shown once). */
  twoFactorEnable(code: string) {
    return request<{ recoveryCodes: string[] }>(this.t, 'POST', '/api/auth/2fa/enable', { code })
  }
  twoFactorDisable(password: string, code: string) {
    return request<void>(this.t, 'POST', '/api/auth/2fa/disable', { password, code })
  }
  /** App passwords for mail apps, and the server settings those apps need. */
  appPasswords() {
    return request<{ appPasswords: AppPassword[]; server: MailServerSettings }>(this.t, 'GET', '/api/auth/app-passwords')
  }
  /** Needs the account password. The returned password is shown only this once. */
  createAppPassword(name: string, password: string) {
    return request<NewAppPassword>(this.t, 'POST', '/api/auth/app-passwords', { name, password })
  }
  deleteAppPassword(id: string) {
    return request<void>(this.t, 'DELETE', `/api/auth/app-passwords/${encodeURIComponent(id)}`)
  }
  logout() {
    return request<void>(this.t, 'POST', '/api/auth/logout')
  }
  /** Ends every session of the account, on every device (this one included). */
  logoutAll() {
    return request<void>(this.t, 'POST', '/api/auth/logout-all')
  }
  me() {
    return request<Me>(this.t, 'GET', '/api/auth/me')
  }

  // --- push notifications (mobile app)
  /**
   * Which platforms the server can notify, whether this session's phone is registered, and what a
   * notification shows: nothing of the message, the sender, or the sender and subject.
   */
  pushStatus() {
    return request<{ ios: boolean; android: boolean; registered: boolean; preview: 'none' | 'sender' | 'subject' }>(this.t, 'GET', '/api/push/device')
  }
  /**
   * Registers this phone's native token (APNs or FCM). enabled is false when the server has no credentials for the platform.
   * account is the app's own opaque name for this account, sent back in each notification so a tap opens the right account.
   */
  registerPush(token: string, platform: 'ios' | 'android', account?: string) {
    return request<{ enabled: boolean }>(this.t, 'PUT', '/api/push/device', { token, platform, account })
  }
  /** Stops notifications to this phone. Signing out does this too. */
  unregisterPush() {
    return request<void>(this.t, 'DELETE', '/api/push/device')
  }

  // --- admin
  users() {
    return request<AdminUser[]>(this.t, 'GET', '/api/admin/users')
  }
  createUser(u: { email: string; displayName: string; password: string; aliases: string[]; quotaMB?: number; isAdmin?: boolean }) {
    return request<{ id: string }>(this.t, 'POST', '/api/admin/users', u)
  }
  updateUser(id: string, patch: { displayName?: string; password?: string; aliases?: string[]; quotaMB?: number; isAdmin?: boolean }) {
    return request<void>(this.t, 'PATCH', `/api/admin/users/${encodeURIComponent(id)}`, patch)
  }
  deleteUser(id: string) {
    return request<void>(this.t, 'DELETE', `/api/admin/users/${encodeURIComponent(id)}`)
  }
  /** For someone who lost their phone and recovery codes. */
  resetUserTwoFactor(id: string) {
    return request<void>(this.t, 'DELETE', `/api/admin/users/${encodeURIComponent(id)}/2fa`)
  }
  groups() {
    return request<AdminGroup[]>(this.t, 'GET', '/api/admin/groups')
  }
  createGroup(g: { email: string; title: string; members: string[] }) {
    return request<void>(this.t, 'POST', '/api/admin/groups', g)
  }
  updateGroup(id: string, patch: { title?: string; members?: string[] }) {
    return request<void>(this.t, 'PATCH', `/api/admin/groups/${encodeURIComponent(id)}`, patch)
  }
  deleteGroup(id: string) {
    return request<void>(this.t, 'DELETE', `/api/admin/groups/${encodeURIComponent(id)}`)
  }
  domains() {
    return request<AdminDomain[]>(this.t, 'GET', '/api/admin/domains')
  }
  addDomain(name: string) {
    return request<void>(this.t, 'POST', '/api/admin/domains', { name })
  }
  checkDomain(name: string) {
    return request<DnsReport>(this.t, 'GET', `/api/admin/domains/${encodeURIComponent(name)}/dns`)
  }
  /** Zones in the connected Cloudflare account (connected=false when no token is set). */
  cloudflareZones() {
    return request<CloudflareZones>(this.t, 'GET', '/api/admin/cloudflare')
  }
  /** Hosts the domain and publishes DKIM, SPF (merged), DMARC and discovery records. Never touches MX. */
  setupDomain(name: string) {
    return request<{ created: boolean; changes: DnsChange[] }>(this.t, 'POST', `/api/admin/domains/${encodeURIComponent(name)}/setup`)
  }
  mxPreview(name: string) {
    return request<MxPreview>(this.t, 'GET', `/api/admin/domains/${encodeURIComponent(name)}/mx`)
  }
  /** Points the domain's MX at this server; the old records are saved for undoMx. */
  switchMx(name: string) {
    return request<{ changes: DnsChange[] }>(this.t, 'POST', `/api/admin/domains/${encodeURIComponent(name)}/mx`)
  }
  undoMx(name: string) {
    return request<{ changes: DnsChange[] }>(this.t, 'DELETE', `/api/admin/domains/${encodeURIComponent(name)}/mx`)
  }
  system() {
    return request<{ jobs: Record<string, number>; activeSessions: number; mailHost: string }>(this.t, 'GET', '/api/admin/system')
  }
  audit() {
    return request<AuditEntry[]>(this.t, 'GET', '/api/admin/audit')
  }
}
