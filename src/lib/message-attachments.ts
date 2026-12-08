import crypto from 'crypto'
import path from 'path'
import { resolveUploadDir } from '@/lib/upload-dir'
/** Message files never share the chore-photo directory or URL contract. */
export const MESSAGE_ATTACHMENT_PATH_PREFIX = '/api/messages/attachments/'
export const MESSAGE_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024
// A single upload has one file plus bounded multipart field/header overhead.
// The route rejects explicit invalid/oversized Content-Length values and
// applies this same cap while reading the body when browser FormData omits the
// header, keeping ordinary multipart clients within the 5 MiB file contract.
export const MESSAGE_ATTACHMENT_MAX_REQUEST_BYTES = MESSAGE_ATTACHMENT_MAX_BYTES + 1024 * 1024
export const MESSAGE_ATTACHMENT_STALE_AGE_MS = 24 * 60 * 60 * 1000
export const MESSAGE_ATTACHMENT_STALE_BATCH = 20
export const MESSAGE_ATTACHMENT_FILENAME_RE =
  /^[a-f0-9]{32}\.(jpg|png|webp|heic)$/i

export type MessageAttachmentMime =
  'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic'

export function messageAttachmentPath(id: string): string {
  return `${MESSAGE_ATTACHMENT_PATH_PREFIX}${encodeURIComponent(id)}`
}

export function messageAttachmentDir(uploadDir = resolveUploadDir()): string {
  return path.join(uploadDir, 'messages')
}

export function messageAttachmentFilename(
  familyId: string,
  bytes: Uint8Array,
  ext: string,
): string {
  return `${crypto.createHash('sha256').update(`family:${familyId}\nmessage\n`).update(bytes).digest('hex').slice(0, 32)}.${ext}`
}

export function messageAttachmentFilePath(
  filename: string,
  uploadDir = resolveUploadDir(),
): string {
  if (!MESSAGE_ATTACHMENT_FILENAME_RE.test(filename))
    throw new Error('Invalid message attachment filename')
  const root = path.resolve(messageAttachmentDir(uploadDir))
  const resolved = path.resolve(root, filename)
  if (!resolved.startsWith(`${root}${path.sep}`))
    throw new Error('Invalid message attachment path')
  return resolved
}

export type StoredMessageAttachment = {
  id: string
  filename: string
  content_type: MessageAttachmentMime
  size_bytes: number
}

/**
 * Persist a message image and its household ownership row. The caller must
 * authenticate and feature-gate before calling this helper.
 */
export async function storeMessageAttachment(
  familyId: string,
  userId: string,
  bytes: Uint8Array,
  contentType: MessageAttachmentMime,
  ext: string,
  uploadDir = resolveUploadDir(),
  actorGeneration?: number,
): Promise<StoredMessageAttachment> {
  const [{ getPrivateObjectStore }, { storeD1MessageAttachment }] = await Promise.all([
    import('@/lib/cloudflare/storage'),
    import('@/lib/cloudflare/message-attachments'),
  ])
  const row = await storeD1MessageAttachment({
    familyId,
    userId,
    generation: actorGeneration ?? 0,
    bytes,
    contentType,
    ext,
    bucket: await getPrivateObjectStore(),
  })
  return {
    id: row.id,
    filename: row.filename,
    content_type: row.content_type as MessageAttachmentMime,
    size_bytes: row.size_bytes,
  }
}

/** Remove only unclaimed draft message attachments for one household. */
export async function pruneUnboundMessageAttachments(
  familyId: string,
  options: { uploadDir?: string; now?: number } = {},
): Promise<number> {
  const [{ getPrivateObjectStore }, { pruneD1MessageAttachments }] = await Promise.all([
    import('@/lib/cloudflare/storage'),
    import('@/lib/cloudflare/message-attachments'),
  ])
  return pruneD1MessageAttachments({
    familyId,
    bucket: await getPrivateObjectStore(),
    now: options.now,
  }).catch(() => 0)
}
