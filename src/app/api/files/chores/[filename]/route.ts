import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-refusal'
import { CHORE_PHOTO_FILENAME_RE } from '@/lib/chore-photos'
import { resolveUploadDir } from '@/lib/upload-dir'
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const UPLOAD_DIR = resolveUploadDir()
const FILENAME_RE = CHORE_PHOTO_FILENAME_RE

// GET /api/files/chores/[filename] — serve a chore verification photo
//
// These are photographs of children. They were previously served to anyone who
// held the URL, with no session and no family scoping, and cached `public,
// immutable` for a year. The unguessable filename was the only protection, and
// it is not a privacy control: a URL survives in a screenshot, a forwarded
// message, browser sync, a log line, or a proxy cache.
//
// Now: authenticated callers only, and only the family that owns the photo.
//
// Ownership (D3, #102): an `Upload` row, written by POST /api/upload, records
// the owning family of every file stored since D3, and is authoritative when
// present. Files stored earlier have no row; for those (legacy, expand phase)
// ownership is resolved through a chore or chore assignment of the caller's
// family that references the file. See canFamilyReadChorePhoto and
// docs/security/API_ISOLATION_AUDIT.md (D3) for the planned contract step. A
// file that neither path assigns to the caller's family is not served at all.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  const deviceRefusal = await refusePairedDevice(request)
  if (deviceRefusal) return deviceRefusal

  const { filename } = await params

  // Strict allowlist — no path separators, no '..', only known extension
  if (!FILENAME_RE.test(filename)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Authenticate before touching the filesystem, so an unauthenticated caller
  // learns nothing — not even whether the file exists.
  const [auth, authError] = await authenticateWithFamily(request)
  if (authError) return authError

  const [{ getPrivateObjectStore, privateObjectGenerationKey, privateObjectKey }, { canD1FamilyReadChorePhoto, d1GetChoreUpload }] = await Promise.all([
    import('@/lib/cloudflare/storage'),
    import('@/lib/cloudflare/uploads'),
  ])
  if (!(await canD1FamilyReadChorePhoto(auth.user.family_id, filename))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const bucket = await getPrivateObjectStore()
  const upload = await d1GetChoreUpload(auth.user.family_id, filename)
  const object = upload
    ? await bucket.get(privateObjectGenerationKey(auth.user.family_id, 'chores', filename, upload.id)) ?? await bucket.get(privateObjectKey(auth.user.family_id, 'chores', filename))
    : await bucket.get(privateObjectKey(auth.user.family_id, 'chores', filename))
  if (!object) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return new NextResponse(object.body as unknown as BodyInit, {
    status: 200,
    headers: {
      'Content-Type': object.httpMetadata?.contentType ?? contentTypeFor(filename),
      'Cache-Control': 'private, max-age=300',
      ...(object.etag ? { ETag: `"${object.etag}"` } : {}),
    },
  })
  // Defense in depth — ensure the resolved path is still inside UPLOAD_DIR/chores
  // Cross-family and unowned files get the same 404 as a missing file, so the
  // response does not confirm that a file exists in another household.
  // Private, not public. These are children's photographs: shared and
  // intermediary caches must not retain them, and `immutable` told clients never
  // to revalidate — both removed. The content hash still makes a short-lived
  // browser cache safe.
}

function contentTypeFor(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'png':
      return 'image/png'
    case 'webp':
      return 'image/webp'
    case 'heic':
      return 'image/heic'
    default:
      return 'application/octet-stream'
  }
}
