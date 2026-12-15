// AI app connections over MCP, end to end on D1: client registration, the
// authorize → Allow → token exchange (PKCE), the MCP endpoint and its tools,
// refresh rotation, disconnect, password-change revocation, parent-only
// consent and two-household isolation.
import { NextRequest } from 'next/server'
import { randomBytes } from 'node:crypto'
import { routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import * as register from '@/app/api/mcp/oauth/register/route'
import * as authorize from '@/app/api/mcp/oauth/authorize/route'
import * as consent from '@/app/api/mcp/oauth/consent/route'
import * as tokenRoute from '@/app/api/mcp/oauth/token/route'
import * as connections from '@/app/api/mcp/connections/route'
import * as mcp from '@/app/api/mcp/route'
import * as asMeta from '@/app/.well-known/oauth-authorization-server/route'
import * as prMeta from '@/app/.well-known/oauth-protected-resource/[[...resource]]/route'
import { pkceChallenge } from '../oauth-store'
import { PENDING_COOKIE } from '../pending-authorization'

const FAM = 'mcpd1-family'
const FAM2 = 'mcpd1-family-2'
const PARENT = 'mcpd1-parent'
const KID = 'mcpd1-kid'
const OTHER = 'mcpd1-other'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'

function base(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(new URL(path, 'http://localhost'), init)
}

async function registerClient(): Promise<string> {
  const res = await register.POST(
    base('/api/mcp/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }),
    }),
  )
  expect(res.status).toBe(201)
  return ((await res.json()) as { client_id: string }).client_id
}

/** authorize → (cookie) → consent as `userId` → returns the consent response. */
async function consentAs(clientId: string, userId: string, verifier: string, decision = 'allow') {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: 'S256',
    state: 'xyz',
  })
  const auth = await authorize.GET(base(`/api/mcp/oauth/authorize?${q}`))
  expect(auth.status).toBe(302)
  expect(auth.headers.get('location')).toContain('/dashboard/connect-ai')
  const cookie = auth.headers.get('set-cookie')!.match(new RegExp(`${PENDING_COOKIE}=([^;]+)`))![1]
  return consent.POST(routeRequest('/api/mcp/oauth/consent', { as: userId, body: { decision }, headers: { cookie: `${PENDING_COOKIE}=${cookie}` } }))
}

async function exchange(clientId: string, code: string, verifier: string) {
  return tokenRoute.POST(
    base('/api/mcp/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT }).toString(),
    }),
  )
}

async function connect(userId = PARENT) {
  const clientId = await registerClient()
  const verifier = randomBytes(32).toString('base64url')
  const res = await consentAs(clientId, userId, verifier)
  expect(res.status).toBe(200)
  const redirect = new URL(((await res.json()) as { redirect: string }).redirect)
  expect(redirect.origin + redirect.pathname).toBe(REDIRECT)
  expect(redirect.searchParams.get('state')).toBe('xyz')
  const code = redirect.searchParams.get('code')!
  const tokens = await exchange(clientId, code, verifier)
  expect(tokens.status).toBe(200)
  return { clientId, code, verifier, ...((await tokens.json()) as { access_token: string; refresh_token: string }) }
}

let rpcId = 0
async function rpc(token: string | null, method: string, params: Record<string, unknown> = {}) {
  const res = await mcp.POST(
    base('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    }),
  )
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null }
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await rpc(token, 'tools/call', { name, arguments: args })
  expect(res.status).toBe(200)
  return res.body.result as { isError: boolean; structuredContent: { status: number; ok: boolean; body: any; error?: string } }
}

describe('MCP AI app connections on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    d1.seed.household({
      id: FAM,
      features: { notes: true },
      members: [
        { id: PARENT, role: 'parent' },
        { id: KID, role: 'child' },
      ],
    })
    d1.seed.household({ id: FAM2, features: { notes: true }, members: [{ id: OTHER, role: 'parent' }] })
    d1.insert('PinnedNote', [
      { id: 'mcpd1-note', family_id: FAM, title: 'Home wifi', body: 'own', created_by: PARENT },
      { id: 'mcpd1-foreign', family_id: FAM2, title: 'FOREIGN note', body: 'foreign', created_by: OTHER },
    ])
  })

  it('publishes discovery metadata', async () => {
    const as = (await (await asMeta.GET(base('/.well-known/oauth-authorization-server'))).json()) as Record<string, unknown>
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(String(as.registration_endpoint)).toMatch(/\/api\/mcp\/oauth\/register$/)
    const pr = (await (await prMeta.GET(base('/.well-known/oauth-protected-resource/api/mcp'))).json()) as Record<string, unknown>
    expect(String(pr.resource)).toMatch(/\/api\/mcp$/)
  })

  it('asks for sign-in with a 401 and resource metadata when no token is sent', async () => {
    const res = await rpc(null, 'initialize')
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata=')
    expect((await rpc('hwa_not-a-real-token', 'tools/list')).status).toBe(401)
  })

  it('connects a parent and runs named and catch-all tools as that parent', async () => {
    const { access_token } = await connect()
    const init = await rpc(access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    expect(init.body.result.serverInfo.name).toBe('herewoven')
    const list = await rpc(access_token, 'tools/list')
    const names = list.body.result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(expect.arrayContaining(['get_household', 'create_chore', 'call_api', 'list_api_endpoints']))

    const created = await tool(access_token, 'create_note', { title: 'From the AI', body: 'hello' })
    expect(created.isError).toBe(false)
    expect(d1.count('PinnedNote', 'family_id = ? AND title = ?', FAM, 'From the AI')).toBe(1)

    const notes = await tool(access_token, 'list_notes')
    const text = JSON.stringify(notes.structuredContent.body)
    expect(text).toContain('Home wifi')
    expect(text).toContain('From the AI')
    expect(text).not.toContain('FOREIGN')

    const viaCatchAll = await tool(access_token, 'call_api', { method: 'GET', path: '/api/notes' })
    expect(viaCatchAll.structuredContent.status).toBe(200)

    const endpoints = await tool(access_token, 'list_api_endpoints', { filter: 'budget' })
    expect(JSON.stringify(endpoints.structuredContent)).toContain('/api/budget/transactions')
    const described = await tool(access_token, 'describe_api_endpoint', { path: '/api/notes', method: 'POST' })
    expect(JSON.stringify(described.structuredContent)).toContain('createNoteSchema')
  })

  it('creates and lists a chore and sends a message through the named tools', async () => {
    const { access_token } = await connect()
    const chore = await tool(access_token, 'create_chore', { title: 'Feed the cat', assigned_to: KID, due_date: '2026-12-20' })
    expect(chore.structuredContent).toMatchObject({ ok: true })
    const row = d1.get('SELECT id FROM "Chore" WHERE family_id = ? AND title = ?', FAM, 'Feed the cat') as { id: string }
    expect(row).toBeTruthy()
    const listed = await tool(access_token, 'list_chores')
    expect(JSON.stringify(listed.structuredContent.body)).toContain('Feed the cat')
    const message = await tool(access_token, 'send_message', { content: 'Dinner at 6' })
    expect(message.structuredContent).toMatchObject({ ok: true })
    expect(d1.count('Message', 'family_id = ?', FAM)).toBe(1)
  })

  it('a retried write with the same idempotency_key is not done twice', async () => {
    const { access_token } = await connect()
    const first = await tool(access_token, 'create_chore', { title: 'Take out recycling', assigned_to: KID, due_date: '2026-12-21' })
    expect(first.structuredContent).toMatchObject({ ok: true })
    const key = (first.structuredContent as { idempotency_key?: string }).idempotency_key
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
    const retry = await tool(access_token, 'create_chore', { title: 'Take out recycling', assigned_to: KID, due_date: '2026-12-21', idempotency_key: key })
    expect(retry.structuredContent).toMatchObject({ ok: true })
    expect(d1.count('Chore', 'family_id = ? AND title = ?', FAM, 'Take out recycling')).toBe(1)
  })

  it('reaches routes that read the session from the request cookie header (medications, sick days, features, travel)', async () => {
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ notes: true, 'sick-days': true, travel: true }), FAM)
    const { access_token } = await connect()
    for (const path of ['/api/medications', '/api/sick-days', '/api/family/features', '/api/family/travel']) {
      const res = await tool(access_token, 'call_api', { method: 'GET', path })
      expect([path, res.structuredContent.status]).toEqual([path, 200])
    }
  })

  it('cannot touch another household and refuses blocked routes', async () => {
    const { access_token } = await connect()
    const before = d1.get('SELECT title FROM "PinnedNote" WHERE id = ?', 'mcpd1-foreign')
    const edit = await tool(access_token, 'call_api', { method: 'PATCH', path: '/api/notes/mcpd1-foreign', body: { id: 'mcpd1-foreign', title: 'hacked' } })
    expect(edit.isError).toBe(true)
    expect(d1.get('SELECT title FROM "PinnedNote" WHERE id = ?', 'mcpd1-foreign')).toEqual(before)

    for (const path of ['/api/auth/change-password', '/api/users/deletion', '/api/mcp/connections', '/api/device/me', '/api/cron/morning-summary']) {
      const blocked = await tool(access_token, 'call_api', { method: 'POST', path })
      expect(blocked.structuredContent.status).toBe(403)
    }
    const traversal = await tool(access_token, 'call_api', { method: 'GET', path: '/api/../api/notes' })
    expect(traversal.structuredContent.status).toBe(400)
  })

  it('only parents can allow a connection', async () => {
    const clientId = await registerClient()
    const res = await consentAs(clientId, KID, randomBytes(32).toString('base64url'))
    expect(res.status).toBe(403)
    expect(d1.count('McpOAuthCode')).toBe(0)
  })

  it('cancel sends access_denied back to the app', async () => {
    const clientId = await registerClient()
    const res = await consentAs(clientId, PARENT, randomBytes(32).toString('base64url'), 'deny')
    const redirect = new URL(((await res.json()) as { redirect: string }).redirect)
    expect(redirect.searchParams.get('error')).toBe('access_denied')
  })

  it('codes are single-use and need the right PKCE verifier', async () => {
    const clientId = await registerClient()
    const verifier = randomBytes(32).toString('base64url')
    const res = await consentAs(clientId, PARENT, verifier)
    const code = new URL(((await res.json()) as { redirect: string }).redirect).searchParams.get('code')!
    expect((await exchange(clientId, code, randomBytes(32).toString('base64url'))).status).toBe(400)
    // The failed try spent the code.
    expect((await exchange(clientId, code, verifier)).status).toBe(400)
  })

  it('rotates refresh tokens, and disconnect or a password change ends access', async () => {
    const first = await connect()
    const refresh = (token: string) =>
      tokenRoute.POST(
        base('/api/mcp/oauth/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: first.clientId }).toString(),
        }),
      )
    const rotated = await refresh(first.refresh_token)
    expect(rotated.status).toBe(200)
    const next = (await rotated.json()) as { access_token: string; refresh_token: string }
    expect((await refresh(first.refresh_token)).status).toBe(400)
    expect((await rpc(first.access_token, 'ping')).status).toBe(401)
    expect((await rpc(next.access_token, 'ping')).status).toBe(200)

    const listed = (await (await connections.GET(routeRequest('/api/mcp/connections', { as: PARENT }))).json()) as { connections: Array<{ id: string; appName: string }> }
    expect(listed.connections).toHaveLength(1)
    expect(listed.connections[0].appName).toBe('Claude')
    // Another parent cannot disconnect it.
    expect((await connections.DELETE(routeRequest('/api/mcp/connections', { as: OTHER, method: 'DELETE', body: { id: listed.connections[0].id } }))).status).toBe(404)
    expect((await connections.DELETE(routeRequest('/api/mcp/connections', { as: PARENT, method: 'DELETE', body: { id: listed.connections[0].id } }))).status).toBe(200)
    expect((await rpc(next.access_token, 'ping')).status).toBe(401)

    const second = await connect()
    expect((await rpc(second.access_token, 'ping')).status).toBe(200)
    d1.run('UPDATE "User" SET token_version = token_version + 1 WHERE id = ?', PARENT)
    expect((await rpc(second.access_token, 'ping')).status).toBe(401)
  })

  it('a parent demoted to child loses access', async () => {
    const { access_token } = await connect()
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'child', PARENT)
    expect((await rpc(access_token, 'tools/list')).status).toBe(401)
  })
})
