import { NextResponse, type NextRequest } from 'next/server'
import { authenticateWithFamily, requireParent } from '@/lib/api-auth'
import { refusePairedDevice } from '@/lib/device-route'
import { getD1Database } from '@/lib/cloudflare/database'
import { listMcpConnections, revokeMcpConnection } from '@/lib/mcp/oauth-store'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'
const noStore = { 'Cache-Control': 'private, no-store' }

// GET - The signed-in parent's connected AI apps.
export async function GET(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const notParent = requireParent(auth.user.role)
    if (notParent) return notParent
    const connections = await listMcpConnections(await getD1Database(), auth.user.id)
    return NextResponse.json({ connections }, { headers: noStore })
  } catch (err) {
    logRouteError('GET /api/mcp/connections', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE - Disconnect one of the caller's AI apps: { id }.
export async function DELETE(request: NextRequest) {
  try {
    const deviceRefusal = await refusePairedDevice(request)
    if (deviceRefusal) return deviceRefusal
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error
    const notParent = requireParent(auth.user.role)
    if (notParent) return notParent
    let id: unknown
    try {
      id = ((await request.json()) as { id?: unknown })?.id
    } catch {
      id = undefined
    }
    if (typeof id !== 'string' || id.length === 0 || id.length > 100) {
      return NextResponse.json({ error: 'id is required' }, { status: 400, headers: noStore })
    }
    const revoked = await revokeMcpConnection(await getD1Database(), auth.user.id, id)
    if (!revoked) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: noStore })
    return NextResponse.json({ ok: true }, { headers: noStore })
  } catch (err) {
    logRouteError('DELETE /api/mcp/connections', err, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
