import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getServerActor } from '@/lib/supabase/server'
import { getD1Database } from '@/lib/cloudflare/database'
import { findMcpClient, scopeOfResource } from '@/lib/mcp/oauth-store'
import { openPendingAuthorization, PENDING_COOKIE } from '@/lib/mcp/pending-authorization'
import { isParentRole } from '@/lib/role-capabilities'
import ConnectAiClient from './ConnectAiClient'

export const metadata: Metadata = { title: 'Connect an AI app', referrer: 'no-referrer' }
export const dynamic = 'force-dynamic'

/**
 * "Allow <app> to use Herewoven?" — the OAuth consent step for AI apps
 * (Claude, ChatGPT, any MCP client). Reached from /api/mcp/oauth/authorize,
 * which leaves the app's request in a signed cookie. Parents only.
 */
export default async function ConnectAiPage() {
  const actor = await getServerActor()
  if (!actor) redirect('/login?redirect=/dashboard/connect-ai')
  const pending = openPendingAuthorization((await cookies()).get(PENDING_COOKIE)?.value)
  const client = pending ? await findMcpClient(await getD1Database(), pending.clientId) : null
  return (
    <ConnectAiClient
      appName={client?.name ?? null}
      everyday={pending !== null && scopeOfResource(pending.resource) === 'directory'}
      expired={!pending || !client}
      isParent={isParentRole(actor.role) && Boolean(actor.family_id)}
    />
  )
}
