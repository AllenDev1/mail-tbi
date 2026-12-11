import { request, type Transport } from './transport'
import type { AdminDomain, AdminGroup, AdminUser, AuditEntry, CloudflareZones, DnsChange, DnsReport, Me, MxPreview } from './types'

/** Client for the TBI backend's own endpoints (sign-in and admin console). */
export class TbiApi {
  private readonly t: Transport
  constructor(t: Transport) {
    this.t = t
  }

  login(email: string, password: string, client: 'web' | 'mobile' = 'web') {
    return request<{ user: Me; token?: string }>(this.t, 'POST', '/api/auth/login', { email, password, client })
  }
  logout() {
    return request<void>(this.t, 'POST', '/api/auth/logout')
  }
  me() {
    return request<Me>(this.t, 'GET', '/api/auth/me')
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
