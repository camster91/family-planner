import { mutateD1NotificationInbox } from '@/lib/cloudflare/notification-inbox'
import { readBoundedJson, RequestBodyTooLargeError } from "@/lib/bounded-body"
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { authenticateRequest } from '@/lib/api-auth'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'
const schema = z.object({
  notificationId: z.string().min(1).max(200),
  minutes: z.union([z.literal(15), z.literal(60), z.literal(180), z.literal(1440), z.null()]),
}).strict()

/** Set/clear on the caller's own row; no new delivery or scheduler.
 * A delayed repeat recomputes relative time, so an unknown outcome needs a read
 * before a person deliberately chooses another delay. It is not an exact retry.
 */
export async function PATCH(request: NextRequest) {
  try {
    const [payload, error] = await authenticateRequest(request)
    if (error) return error
    let body: unknown
    try {
      body = await readBoundedJson(request, 8 * 1024)
    } catch (error) {
      return NextResponse.json({ error: 'Invalid snooze request' }, { status: error instanceof RequestBodyTooLargeError ? 413 : 400 })
    }
    const parsed = schema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: 'Invalid snooze request' }, { status: 400 })
    const { notificationId, minutes } = parsed.data
    const snoozed_until = minutes === null ? null : new Date(Date.now() + minutes * 60_000)
    const result = await mutateD1NotificationInbox({ userId: payload.userId, generation: payload.tv ?? 0 }, { kind: 'snooze', id: notificationId, until: snoozed_until })
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    logRouteError('PATCH /api/notifications/snooze', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
