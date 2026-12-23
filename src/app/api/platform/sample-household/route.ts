import { NextResponse, type NextRequest } from 'next/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { mcpOrigin } from '@/lib/mcp/http'
import { authenticatePlatformOwner, PLATFORM_NO_STORE } from '@/lib/platform-owner'
import { createSampleHousehold, readSampleHousehold, removeSampleHousehold } from '@/lib/sample-household'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PLATFORM_NO_STORE })

async function respond(request: NextRequest, work: () => Promise<unknown>) {
  const [, error] = await authenticatePlatformOwner(request)
  if (error) return error
  try {
    return json(await work())
  } catch (caught) {
    logRouteError(`${request.method} /api/platform/sample-household`, caught, getRequestId(request))
    return json({ code: 'SAVE_FAILED' }, 500)
  }
}

// GET - The sample household for app reviewers: its sign-in email and end date, never the password.
export async function GET(request: NextRequest) {
  return respond(request, async () => ({ sample: await readSampleHousehold(await getD1Database()) }))
}

// POST - Make the sample household, or start it over with a new password. The password is only ever in this answer.
export async function POST(request: NextRequest) {
  return respond(request, async () => {
    const { password, ...sample } = await createSampleHousehold(await getD1Database(), mcpOrigin(request))
    return { sample, password }
  })
}

// DELETE - Delete the sample household and end every session and AI connection it has.
export async function DELETE(request: NextRequest) {
  return respond(request, async () => {
    await removeSampleHousehold(await getD1Database())
    return { sample: null }
  })
}
