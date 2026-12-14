// JMAP Mail types (RFC 8621), limited to the fields the apps use.

export type Id = string

export interface EmailAddress {
  name?: string | null
  email: string
}

export type MailboxRole = 'inbox' | 'archive' | 'drafts' | 'sent' | 'junk' | 'trash' | 'important' | null

export interface Mailbox {
  id: Id
  name: string
  parentId: Id | null
  role: MailboxRole
  sortOrder: number
  totalEmails: number
  unreadEmails: number
  totalThreads: number
  unreadThreads: number
}

export interface EmailBodyPart {
  partId: string | null
  blobId: Id | null
  size: number
  name: string | null
  type: string
  charset?: string | null
  disposition?: string | null
  cid?: string | null
}

export interface EmailBodyValue {
  value: string
  isEncodingProblem?: boolean
  isTruncated?: boolean
}

export type Keywords = Record<string, boolean>

export interface EmailSummary {
  id: Id
  threadId: Id
  mailboxIds: Record<Id, boolean>
  keywords: Keywords
  from: EmailAddress[] | null
  to: EmailAddress[] | null
  subject: string | null
  receivedAt: string
  preview: string
  hasAttachment: boolean
  size: number
}

export interface Email extends EmailSummary {
  cc: EmailAddress[] | null
  bcc: EmailAddress[] | null
  replyTo: EmailAddress[] | null
  sentAt: string | null
  messageId: string[] | null
  inReplyTo: string[] | null
  references: string[] | null
  textBody: EmailBodyPart[]
  htmlBody: EmailBodyPart[]
  attachments: EmailBodyPart[]
  bodyValues: Record<string, EmailBodyValue>
  /** Authentication-Results header, used for the phishing warnings. */
  'header:Authentication-Results:asText'?: string | null
  /** Spam verdict headers added by Stalwart. */
  'header:X-Spam-Status:asText'?: string | null
}

export interface Identity {
  id: Id
  name: string
  email: string
  replyTo: EmailAddress[] | null
  textSignature: string
  htmlSignature: string
  mayDelete: boolean
}

export interface Session {
  username: string
  apiUrl: string
  downloadUrl: string
  uploadUrl: string
  eventSourceUrl: string
  primaryAccounts: Record<string, Id>
  accounts: Record<Id, { name: string; isPersonal: boolean; isReadOnly: boolean }>
  capabilities: Record<string, unknown>
  state: string
}

export type Invocation = [name: string, args: Record<string, unknown>, callId: string]

export interface JmapResponse {
  methodResponses: Invocation[]
  sessionState: string
}

/** Where a message is filed and how it is flagged, kept so a move can be undone. */
export interface EmailPlacement {
  id: Id
  mailboxIds: Record<Id, boolean>
  keywords: Record<string, boolean>
}

export interface Draft {
  from: EmailAddress
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  text: string
  /** Formatted body. When given, the message is sent as multipart/alternative with `text` as the plain part. */
  html?: string
  inReplyTo?: string[] | null
  references?: string[] | null
  attachments?: { blobId: Id; type: string; name: string; size: number }[]
}

// ----- TBI backend API

/** An app password for a mail app (Outlook, Apple Mail, Thunderbird). Its secret is shown only once. */
export interface AppPassword {
  id: string
  name: string
  createdAt: string
}

/** Returned once, when the app password is created. */
export interface NewAppPassword extends AppPassword {
  password: string
}

/** What a mail app needs besides the address and app password. */
export interface MailServerSettings {
  host: string
  /** IMAP over TLS */
  imapPort: number
  /** SMTP over TLS */
  smtpPort: number
  /** SMTP with STARTTLS */
  submissionPort: number
}

export interface Me {
  /** Primary address of the signed-in account. */
  login: string
  displayName: string
  isAdmin: boolean
  /** Primary address followed by aliases (possibly on other company domains). */
  addresses: string[]
  /** Every domain hosted by the company. */
  domains: string[]
  /** Two-step sign-in is on for this account. */
  twoFactor?: boolean
  /** Admin whose session lacks two-step sign-in: the admin console stays locked until it does. */
  twoFactorRequired?: boolean
}

export interface SignedIn {
  user: Me
  /** Mobile only: the bearer token (the web app gets a cookie). */
  token?: string
  twoFactorRequired?: undefined
}

export type LoginResult = SignedIn | { twoFactorRequired: true; challenge: string; user?: undefined }

export interface AdminUser {
  id: string
  email: string
  displayName: string
  emails: string[]
  quotaMB: number
  usedMB: number
  isAdmin: boolean
  twoFactor?: boolean
}

export interface AdminGroup {
  id: string
  email: string
  title: string
  members: string[]
}

export interface DnsCheck {
  kind: 'MX' | 'SPF' | 'DKIM' | 'DMARC' | 'OTHER'
  type: string
  name: string
  expected: string
  found: string[] | null
  status: 'ok' | 'missing' | 'mismatch' | 'optional'
  note?: string
  required: boolean
}

export interface DnsReport {
  domain: string
  currentProvider: string
  receivingHere: boolean
  checks: DnsCheck[]
  ok: boolean
  checkedAt: string
}

/** Zones visible to the server's Cloudflare token. */
export interface CloudflareZones {
  connected: boolean
  zones: { name: string; status: string; hosted: boolean }[]
  error?: string
}

/** One DNS record touched (or deliberately left alone) by a setup step. */
export interface DnsChange {
  action: 'create' | 'update' | 'delete' | 'keep' | 'skip' | 'failed'
  kind: string
  type: string
  name: string
  content: string
  note?: string
}

/** What switching a domain's MX to this server would do. */
export interface MxPreview {
  domain: string
  current: string[]
  target: string
  live: boolean
  currentProvider: string
  warnings: string[]
  canUndo: boolean
}

export interface AdminDomain {
  name: string
  health?: DnsReport
  checkedAt?: string
}

export interface AuditEntry {
  actor: string
  action: string
  target: string
  detail: unknown
  ip: string
  createdAt: string
}
