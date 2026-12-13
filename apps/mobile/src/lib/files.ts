import { Directory, File, Paths } from 'expo-file-system'
import type { EmailBodyPart } from '@tbi/jmap'
import { authHeaders, mail } from './api'
import type { OutgoingAttachment } from './message'

export const MAX_ATTACHMENTS_MB = 25

/** File names from mail are untrusted: keep them to one safe path segment. */
function safeName(name: string) {
  return name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'attachment'
}

/**
 * Downloads an attachment to the cache (once) and opens it in the system viewer
 * (Quick Look on iOS, the matching app on Android), which also offers Share and Save.
 */
export async function openAttachment(a: EmailBodyPart) {
  if (!a.blobId) throw new Error('This attachment cannot be opened.')
  const name = safeName(a.name ?? 'attachment')
  const dir = new Directory(Paths.cache, 'attachments', safeName(a.blobId))
  if (!dir.exists) dir.create({ intermediates: true })
  let file = new File(dir, name)
  if (!file.exists) {
    const url = await mail.downloadUrl(a.blobId, a.name ?? 'attachment', a.type)
    file = await File.downloadFileAsync(url, file, { headers: authHeaders(), idempotent: true })
  }
  if (!(await File.canPreview(file, { mimeType: a.type }))) {
    throw new Error(`No app on this phone can open ${a.name ?? 'this file'}.`)
  }
  await File.preview(file, { title: a.name ?? undefined, mimeType: a.type })
}

/** Lets the person pick files and uploads each one. Returns nothing if they cancel. */
export async function pickFiles(): Promise<File[]> {
  const r = await File.pickFileAsync({ multipleFiles: true })
  return r.canceled ? [] : r.result
}

export async function uploadFile(f: File): Promise<OutgoingAttachment> {
  const s = await mail.getSession()
  const accountId = s.primaryAccounts['urn:ietf:params:jmap:mail']
  const type = f.type || 'application/octet-stream'
  const r = await f.upload(s.uploadUrl.replace('{accountId}', encodeURIComponent(accountId)), {
    headers: { ...authHeaders(), 'Content-Type': type },
  })
  if (r.status < 200 || r.status >= 300) throw new Error(`upload failed (${r.status})`)
  const body = JSON.parse(r.body) as { blobId: string; size: number }
  return { blobId: body.blobId, type, name: f.name, size: body.size ?? f.size ?? 0 }
}
