// Upload limits and opportunistic cleanup for POST /api/upload.
//
// Limits (one place): a per-user rate limit, and a per-household storage quota
// summed over the family's Upload rows.
//
// Cleanup runs inside the upload request (no scheduler, AGENTS.md): each
// upload removes up to STALE_UPLOAD_BATCH of the SAME household's Upload rows
// (and their files) that are older than STALE_UPLOAD_AGE_MS and referenced by
// nothing. References are:
//   * Chore.photo_url and ChoreAssignment.photo_url, in any accepted spelling
//     (`/api/files/chores/<f>`, legacy `/api/files/<f>`, bare `<f>`);
//   * List.image_url (private list covers);
//   * Family.ambient_photo_ids (Upload ids picked for the fridge board).
// An upload is only ever attachable by its own household (chore-photos.ts), so
// only this household's rows are consulted. Cleanup never fails the upload.
//
// Concurrency: candidates are picked outside any lock, then removed in one
// transaction that takes the household lock (orders it with household and
// member deletion and with the upload transaction, ACCOUNT_DELETION.md) and the
// Family row lock that board-settings PATCH holds while it validates and saves
// `ambient_photo_ids` (`lockBoardSettings`). Under those locks every
// reference to the candidates is read again and anything referenced is kept,
// so a photo picked for the board or attached to a chore after the candidate
// read is not removed. A board pick is fully serialised with the delete. Chore
// photo writes validate their Upload row without a lock, so a chore write that
// validated before this transaction and saves after it can still name a removed
// row; only an Upload older than STALE_UPLOAD_AGE_MS that nothing referenced is
// exposed to that, and the photo then reads as missing (404), never another
// household's file.
/** Most photos one user may upload per hour. */
export const UPLOAD_RATE_LIMIT_MAX = 30
export const UPLOAD_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000

/** Total stored bytes per household, across every Upload row. */
export const FAMILY_UPLOAD_QUOTA_BYTES = 500 * 1024 * 1024
export const FAMILY_UPLOAD_QUOTA_MESSAGE =
  'Your family has used all of its photo storage (500 MB). Remove some photos from chores or the board and try again.'

/**
 * Unreferenced uploads younger than this are left alone. The board photo
 * picker lists every household upload, so a photo a parent un-picked stays
 * choosable for a month before it is cleared (O-35).
 */
export const STALE_UPLOAD_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** Most stale uploads removed per upload request. */
export const STALE_UPLOAD_BATCH = 20
// Structural client type so tests can pass the fake Prisma client.

export interface PruneOptions {
  /** Upload root (UPLOAD_DIR); files live under `<root>/chores`. */
  uploadDir: string
  /** A filename the current request is using: never removed. */
  keepFilename?: string
  now?: number
  removeFile?: (absolutePath: string) => Promise<void>
}
