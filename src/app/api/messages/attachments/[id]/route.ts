import { NextRequest, NextResponse } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { featureGate } from '@/lib/feature-gate-server'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** GET /api/messages/attachments/:id — serve only a caller-family attachment. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal
    const [auth, authError] = await authenticateWithFamily(request)
    if (authError) return authError
    const gate = await featureGate(auth.user.family_id, 'messages')
    if (gate) return gate

    const { id } = await params
    const [{ getPrivateObjectStore, privateObjectGenerationKey, privateObjectKey }, { getD1MessageAttachment }] = await Promise.all([
      import('@/lib/cloudflare/storage'),
      import('@/lib/cloudflare/message-attachments'),
    ])
    const attachment = await getD1MessageAttachment(auth.user.family_id, id)
    if (!attachment) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const bucket = await getPrivateObjectStore()
    const object = await bucket.get(privateObjectGenerationKey(auth.user.family_id, 'messages', attachment.filename, attachment.id))
      ?? await bucket.get(privateObjectKey(auth.user.family_id, 'messages', attachment.filename))
    if (!object) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return new NextResponse(object.body as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': object.httpMetadata?.contentType ?? attachment.content_type,
        'Cache-Control': 'private, max-age=300',
        ...(object.etag ? { ETag: `"${object.etag}"` } : {}),
      },
    })
  } catch (error) {
    logRouteError(
      'GET /api/messages/attachments/[id]',
      error,
      getRequestId(request),
    )
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    )
  }
}
