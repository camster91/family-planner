import { NextRequest } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit-db'
import type { RevokeReason } from '@/lib/device-audit'
import {
  deviceClock,
  deviceError,
  deviceInternalError,
  deviceJson,
  killSwitch,
  rateLimited,
  readJson,
} from '@/lib/device-http'
import { requireDeviceManager } from '@/lib/device-route'
import { getRequestId } from '@/lib/request-id'

// Request reasons map onto the fixed audit vocabulary (§10); "other" is a plain parent removal.
const REASONS: Record<string, RevokeReason> = { lost: 'lost', replaced: 'replaced', other: 'parent' }

/**
 * POST /api/family/devices/:id/revoke { reason? } — remove a tablet (parent
 * only). Idempotent: revoking an already-removed tablet returns it unchanged.
 * The tablet's next access, refresh or elevation gets 401 DEVICE_REVOKED.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const off = killSwitch()
  if (off) return off
  try {
    const manager = await requireDeviceManager(request)
    if (!manager.ok) return manager.response
    const { id } = await params
    const { familyId, userId } = manager

    const body = (await readJson(request)) as { reason?: unknown } | undefined
    let reason: RevokeReason = 'parent'
    if (body?.reason !== undefined && body?.reason !== null) {
      const mapped = typeof body.reason === 'string' ? REASONS[body.reason] : undefined
      if (!mapped) return deviceError(400, 'VALIDATION_ERROR', { message: "reason must be 'lost', 'replaced' or 'other'." })
      reason = mapped
    }

    const limit = await checkRateLimit(`device-revoke:${userId}`, 30, 60 * 60 * 1000)
    if (!limit.allowed) return rateLimited(limit)

    const { manageD1Device } = await import('@/lib/cloudflare/device-management')
    const result = await manageD1Device({kind:'person',actor:manager},{kind:'revoke',id,reason},deviceClock.now())
    return result.body ? deviceJson(result.body) : deviceError(result.status,result.code!,{message:result.message})
    // Household audit history (#285): only when this call removed it, in the same transaction.
    // The label is read after the revoke's row update, which waited for any
    // overlapping rename to commit, so the row names the tablet's final label.
  } catch (error) {
    return deviceInternalError('family_devices.revoke', error, getRequestId(request))
  }
}
