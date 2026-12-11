import { request, type Transport } from './transport'
import type { AdminDomain, AdminGroup, AdminUser, AuditEntry, DnsReport, Me } from './types'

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
  system() {
    return request<{ jobs: Record<string, number>; activeSessions: number; mailHost: string }>(this.t, 'GET', '/api/admin/system')
  }
  audit() {
    return request<AuditEntry[]>(this.t, 'GET', '/api/admin/audit')
  }
}
