import { NextRequest } from 'next/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { commitD1ImportedEvents } from '@/lib/cloudflare/calendar-import'
import { D1PersonReceiptError } from '@/lib/cloudflare/person-effect'
import { authenticateWithFamily } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import { log } from '@/lib/logger'
import { importError, importJson } from '@/lib/event-import-http'
import { EVENT_IMPORT_FORBIDDEN_MESSAGE, canImportEvents } from '@/lib/event-import'
import {
  checkCommitRanges,
  commitSchema,
} from '@/lib/event-import-commit'

export const dynamic = 'force-dynamic'

/**
 * POST /api/calendar/import-suggestions/commit `{ events: [...] }` (#270).
 *
 * Creates the reviewed events of one import in a single transaction and
 * returns `201 { eventIds, count, undoToken, undoExpiresAt }`. Each event uses
 * the field rules of `POST /api/events` (title, description, start_time,
 * end_time, location). `Idempotency-Key` is required, one per batch: a retry
 * after a lost response replays the stored result (`Idempotency-Replayed:
 * true`) and creates nothing. The undo token is the only way to undo the
 * batch (see the undo route).
 *
 * Guards as for suggestions: paired device 403 (before person auth), session,
 * `featureGate('calendar')`, parent or teen. Not behind the provider kill
 * switch: it creates ordinary events and never calls the provider.
 */
export async function POST(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    if (!canImportEvents(auth.user.role)) {
      return importError(403, 'EVENT_IMPORT_FORBIDDEN', EVENT_IMPORT_FORBIDDEN_MESSAGE)
    }

    const { key, error: keyError } = readIdempotencyKey(request)
    if (keyError) return keyError
    if (!key) return idempotencyError('IDEMPOTENCY_KEY_REQUIRED')

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return importError(400, 'INVALID_BODY', 'Send JSON with "events".')
    }
    const parsed = commitSchema.safeParse(body)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return importError(400, 'INVALID_BODY', issue ? issue.message : 'Invalid events.')
    }
    const rangeError = checkCommitRanges(parsed.data)
    if (rangeError) return importError(400, 'INVALID_BODY', rangeError)

    try {
      const result = await commitD1ImportedEvents(
        {
          userId: auth.user.id,
          familyId: auth.user.family_id,
          role: auth.user.role,
          generation: auth.payload?.tv ?? 0,
          name: auth.user.name,
        },
        parsed.data,
        key,
        await getD1Database(),
      )
      const response = importJson(result.body, result.status)
      if (result.replayed) response.headers.set('Idempotency-Replayed', 'true')
      return response
    } catch (error) {
      if (error instanceof D1PersonReceiptError)
        return idempotencyError(error.code)
      throw error
    }
  } catch (err) {
    log.warn('event.import.commit.error', { name: err instanceof Error ? err.name : 'unknown' })
    return importError(500, 'INTERNAL_ERROR', 'Internal server error')
  }
}
