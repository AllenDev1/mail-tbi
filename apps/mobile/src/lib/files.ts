import { Directory, File, Paths } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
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

/** A file chosen to attach, with the name and type to send it under. */
export type Picked = { file: File; name: string; type: string; size: number }

/** Lets the person pick files from the Files app (or Android's picker). Empty if they cancel. */
export async function pickFiles(): Promise<Picked[]> {
  const r = await File.pickFileAsync({ multipleFiles: true })
  if (r.canceled) return []
  return r.result.map((file) => ({ file, name: file.name, type: file.type || 'application/octet-stream', size: file.size ?? 0 }))
}

/**
 * Lets the person pick photos and videos from their library. It opens much faster than
 * the Files browser. HEIC photos come back as JPEG, which every mail app can show.
 */
export async function pickPhotos(): Promise<Picked[]> {
  const r = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: true,
    orderedSelection: true,
    quality: 1,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  })
  if (r.canceled) return []
  return r.assets.map((a) => {
    const file = new File(a.uri)
    return {
      file,
      name: a.fileName || file.name,
      type: a.mimeType || file.type || 'application/octet-stream',
      size: a.fileSize ?? file.size ?? 0,
    }
  })
}

export async function uploadFile({ file, name, type, size }: Picked): Promise<OutgoingAttachment> {
  const s = await mail.getSession()
  const accountId = s.primaryAccounts['urn:ietf:params:jmap:mail']
  const r = await file.upload(s.uploadUrl.replace('{accountId}', encodeURIComponent(accountId)), {
    headers: { ...authHeaders(), 'Content-Type': type },
  })
  if (r.status < 200 || r.status >= 300) throw new Error(`upload failed (${r.status})`)
  const body = JSON.parse(r.body) as { blobId: string; size: number }
  return { blobId: body.blobId, type, name, size: body.size ?? size }
}
