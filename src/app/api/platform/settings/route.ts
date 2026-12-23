import { NextResponse, type NextRequest } from 'next/server'
import { readBoundedJson } from '@/lib/bounded-body'
import { redirectUriFor } from '@/lib/calendar-sync/config'
import { getD1Database, type D1Store } from '@/lib/cloudflare/database'
import { authenticatePlatformOwner, PLATFORM_NO_STORE } from '@/lib/platform-owner'
import { describeServices, isPlatformService, PLATFORM_SERVICES, PlatformServiceError, setUpService } from '@/lib/platform-services'
import { readPlatformSettings, writePlatformSettings } from '@/lib/platform-settings'
import { logRouteError } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PLATFORM_NO_STORE })

/** Never a key: only whether each service is on, and a masked hint. */
async function view(db: D1Store) {
  return {
    services: describeServices(await readPlatformSettings(db)),
    redirects: { google: redirectUriFor('google'), microsoft: redirectUriFor('microsoft') },
  }
}

// GET - The owner's outside services: on or off, with a masked hint.
export async function GET(request: NextRequest) {
  const [, error] = await authenticatePlatformOwner(request)
  if (error) return error
  return json(await view(await getD1Database()))
}

// PUT - The owner saves one service's key. It is checked with the service first; nothing is saved if that fails.
export async function PUT(request: NextRequest) {
  const [, error] = await authenticatePlatformOwner(request)
  if (error) return error
  const body = await readBody(request)
  if (!body) return json({ code: 'BAD_VALUE' }, 400)
  try {
    const db = await getD1Database()
    await writePlatformSettings(db, await setUpService(body.service, body.values, await readPlatformSettings(db)))
    return json(await view(db))
  } catch (caught) {
    if (caught instanceof PlatformServiceError) {
      return json({ code: caught.code, ...(caught.options ? { options: caught.options } : {}) }, caught.code === 'CHOOSE_DOMAIN' ? 409 : 400)
    }
    logRouteError('PUT /api/platform/settings', caught, getRequestId(request))
    return json({ code: 'SAVE_FAILED' }, 500)
  }
}

// DELETE - The owner removes a service's saved key.
export async function DELETE(request: NextRequest) {
  const [, error] = await authenticatePlatformOwner(request)
  if (error) return error
  const body = await readBody(request)
  if (!body) return json({ code: 'BAD_VALUE' }, 400)
  const spec = PLATFORM_SERVICES[body.service]
  const db = await getD1Database()
  await writePlatformSettings(db, {}, [...spec.typed, ...(spec.found ?? [])])
  return json(await view(db))
}

async function readBody(request: NextRequest) {
  try {
    const body = (await readBoundedJson(request, 8_192)) as { service?: unknown; values?: unknown } | null
    if (!body || !isPlatformService(body.service)) return null
    const values = body.values && typeof body.values === 'object' ? (body.values as Record<string, unknown>) : {}
    return { service: body.service, values }
  } catch {
    return null
  }
}
