import { postMessage } from '@/lib/message-create-http'
import { parseMessagePaging } from '@/lib/message-paging'
import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { markMessagesReadSchema } from '@/lib/validations'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { readBoundedJson, RequestBodyTooLargeError } from '@/lib/bounded-body'
import { markD1MessagesRead, readD1Messages } from '@/lib/cloudflare/messages'

export const dynamic = 'force-dynamic'
const MESSAGE_READ_BODY_MAX_BYTES = 256 * 1024

// GET - List messages for current user's family
export async function GET(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'messages')
    if (gate) return gate

    const { searchParams } = new URL(request.url)
    const modern = searchParams.has('paging')
    const paging = modern ? parseMessagePaging(searchParams, auth.user.family_id) : null
    if (paging && !paging.ok) return NextResponse.json({ error: paging.error, code: 'MESSAGES_INVALID_PAGE' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
    const cursor = modern ? null : searchParams.get('cursor')
    const rawLimit = modern ? null : searchParams.get('limit')
    let limit = 50
    if (rawLimit !== null && rawLimit !== '') {
      if (!/^\d+$/.test(rawLimit.trim())) {
        return NextResponse.json({ error: 'limit must be a whole number' }, { status: 400 })
      }
      // Clamp to 1..100 rather than refusing an out-of-range page size.
      limit = Math.min(Math.max(parseInt(rawLimit, 10), 1), 100)
    }

    if (paging?.ok) limit = paging.limit
    let legacyCursor: Date | null = null
    if (!modern && cursor) {
      legacyCursor = new Date(cursor)
      if (Number.isNaN(legacyCursor.getTime())) {
        return NextResponse.json({ error: 'cursor must be a valid date-time' }, { status: 400 })
      }
    }
    const result = await readD1Messages(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      { modern, limit, cursor: legacyCursor, paging },
    )
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
    // Cursor position comes from the complete descending page before the DTO
    // is reversed for chronological presentation. No pivot row lookup needed.
  } catch (error) {
    logRouteError('GET /api/messages', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// Legacy clients keep their original endpoint/body contract.
export async function POST(request: NextRequest) { return postMessage(request) }

// PATCH - Mark messages as read
export async function PATCH(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal

    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const gate = await featureGate(auth.user.family_id, 'messages')
    if (gate) return gate

    let body: unknown
    try {
      body = await readBoundedJson(request, MESSAGE_READ_BODY_MAX_BYTES)
    } catch (caught) {
      return NextResponse.json(
        { error: caught instanceof RequestBodyTooLargeError ? 'Request body too large' : 'Invalid JSON' },
        { status: caught instanceof RequestBodyTooLargeError ? 413 : 400 },
      )
    }
    const parsed = markMessagesReadSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { messageIds, markAll } = parsed.data

    const result = await markD1MessagesRead(
      {
        userId: auth.user.id,
        familyId: auth.user.family_id,
        role: auth.user.role,
        generation: auth.payload.tv ?? 0,
      },
      { messageIds, markAll },
    )
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    logRouteError('PATCH /api/messages', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
