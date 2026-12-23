// The owner's page: service keys, the reviewers' sample household, the ChatGPT
// domain code, and what a connection from an app directory can reach.
import { randomBytes } from 'node:crypto'
import { NextRequest } from 'next/server'
import { routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import * as settings from '@/app/api/platform/settings/route'
import * as sampleRoute from '@/app/api/platform/sample-household/route'
import * as challenge from '@/app/.well-known/openai-apps-challenge/route'
import * as prMeta from '@/app/.well-known/oauth-protected-resource/[[...resource]]/route'
import * as login from '@/app/api/auth/login/route'
import * as signup from '@/app/api/auth/register/route'
import * as changePassword from '@/app/api/auth/change-password/route'
import * as invites from '@/app/api/family/invites/route'
import * as family from '@/app/api/family/route'
import * as users from '@/app/api/users/route'
import * as join from '@/app/api/family/join/route'
import * as register from '@/app/api/mcp/oauth/register/route'
import * as authorize from '@/app/api/mcp/oauth/authorize/route'
import * as consent from '@/app/api/mcp/oauth/consent/route'
import * as token from '@/app/api/mcp/oauth/token/route'
import * as fullMcp from '@/app/api/mcp/route'
import * as directoryMcp from '@/app/mcp/route'
import { claudeAiDeploymentReady } from '@/lib/ai/flags'
import { sendMail } from '@/lib/mail'
import { pkceChallenge } from '@/lib/mcp/oauth-store'
import { PENDING_COOKIE } from '@/lib/mcp/pending-authorization'
import { applyPlatformSettings, ensurePlatformSettings, readPlatformSettings, writePlatformSettings } from '@/lib/platform-settings'
import { SAMPLE_EMAIL, SAMPLE_FAMILY_ID, SAMPLE_USER_ID } from '@/lib/sample-account'

// Password hashing runs in a private Worker on D1; use bcrypt here.
jest.mock('@/lib/auth', () => {
  const real = jest.requireActual('@/lib/auth')
  const bcrypt = require('bcryptjs')
  return {
    ...real,
    hashPassword: (password: string) => bcrypt.hash(password, 4),
    verifyPassword: (password: string, hash: string) => bcrypt.compare(password, hash),
    safeVerifyPassword: async (password: string, hash: string | null) => Boolean(hash) && bcrypt.compare(password, hash),
  }
})

const OWNER = 'plat-owner'
const OTHER = 'plat-other'
const FAM = 'plat-family'
const FAM2 = 'plat-family-2'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
const MAILGUN_KEY = 'mailgun-key-0123456789'

const json = async (response: Response) => (await response.json()) as any
const save = (service: string, values: Record<string, string>, as = OWNER) =>
  settings.PUT(routeRequest('/api/platform/settings', { as, method: 'PUT', body: { service, values } }))

describe('owner page on D1', () => {
  const d1 = useD1()
  const realFetch = global.fetch
  let calls: string[] = []
  let answer: (url: string) => Response = () => new Response('{}', { status: 500 })

  beforeEach(() => {
    calls = []
    global.fetch = (async (url: string) => {
      calls.push(String(url))
      return answer(String(url))
    }) as typeof fetch
    d1.seed.household({ id: FAM, features: { notes: true }, members: [{ id: OWNER, role: 'parent' }] })
    d1.seed.household({ id: FAM2, features: { notes: true }, members: [{ id: OTHER, role: 'parent' }] })
    d1.insert('PlatformOwner', { user_id: OWNER })
    d1.insert('PinnedNote', { id: 'plat-note', family_id: FAM, title: 'REAL note', body: 'private', created_by: OWNER })
  })
  afterEach(() => {
    global.fetch = realFetch
    applyPlatformSettings({})
    delete process.env.FAMILY_EVENT_PEOPLE_READY
  })

  it('does not exist for any other parent', async () => {
    for (const response of [
      await settings.GET(routeRequest('/api/platform/settings', { as: OTHER })),
      await save('support', { SUPPORT_EMAIL: 'help@example.test' }, OTHER),
      await settings.DELETE(routeRequest('/api/platform/settings', { as: OTHER, method: 'DELETE', body: { service: 'support' } })),
      await sampleRoute.GET(routeRequest('/api/platform/sample-household', { as: OTHER })),
      await sampleRoute.POST(routeRequest('/api/platform/sample-household', { as: OTHER, method: 'POST' })),
      await sampleRoute.DELETE(routeRequest('/api/platform/sample-household', { as: OTHER, method: 'DELETE' })),
    ]) {
      expect(response.status).toBe(404)
    }
    expect((await settings.GET(routeRequest('/api/platform/settings'))).status).toBe(401)
    expect(d1.count('PlatformSetting')).toBe(0)
  })

  it('sets up email from one Mailgun key, stores it encrypted and never sends it back', async () => {
    const before = process.env.MAILGUN_API_KEY
    answer = (url) =>
      url.includes('api.eu.')
        ? new Response('{}', { status: 401 })
        : Response.json({ items: [{ name: 'sandbox1.mailgun.org', state: 'active' }, { name: 'mg.example.test', state: 'active' }, { name: 'new.test', state: 'unverified' }] })
    const saved = await save('mailgun', { MAILGUN_API_KEY: MAILGUN_KEY })
    expect(saved.status).toBe(200)
    const text = JSON.stringify(await json(saved))
    expect(text).toContain('<noreply@mg.example.test>')
    expect(text).not.toContain(MAILGUN_KEY)
    expect(JSON.stringify(d1.all('SELECT * FROM "PlatformSetting"'))).not.toContain(MAILGUN_KEY)
    expect(process.env.MAILGUN_API_KEY).toBe(MAILGUN_KEY)

    answer = () => Response.json({})
    calls = []
    await sendMail({ to: 'someone@example.test', subject: 's', html: 'h', text: 't' })
    expect(calls).toEqual(['https://api.mailgun.net/v3/mg.example.test/messages'])
    // The sample household's addresses are never handed to Mailgun.
    await sendMail({ to: 'mia@review.invalid', subject: 's', html: 'h', text: 't' })
    expect(calls).toHaveLength(1)

    await settings.DELETE(routeRequest('/api/platform/settings', { as: OWNER, method: 'DELETE', body: { service: 'mailgun' } }))
    expect(d1.count('PlatformSetting')).toBe(0)
    expect(process.env.MAILGUN_API_KEY).toBe(before)
  })

  it('asks which domain when Mailgun has several, and saves nothing until then or when the key is refused', async () => {
    answer = (url) => (url.includes('api.eu.') ? new Response('{}', { status: 401 }) : Response.json({ items: [{ name: 'a.test', state: 'active' }, { name: 'b.test', state: 'active' }] }))
    const ask = await save('mailgun', { MAILGUN_API_KEY: MAILGUN_KEY })
    expect([ask.status, await json(ask)]).toEqual([409, { code: 'CHOOSE_DOMAIN', options: ['a.test', 'b.test'] }])
    expect(d1.count('PlatformSetting')).toBe(0)
    expect((await save('mailgun', { MAILGUN_API_KEY: MAILGUN_KEY, MAILGUN_DOMAIN: 'b.test' })).status).toBe(200)
    expect((await readPlatformSettings(d1.db)).MAILGUN_DOMAIN).toBe('b.test')

    answer = () => new Response('{}', { status: 401 })
    expect(await json(await save('anthropic', { PLATFORM_ANTHROPIC_API_KEY: `sk-ant-${'x'.repeat(30)}` }))).toEqual({ code: 'KEY_REFUSED' })
    expect(await json(await save('anthropic', { PLATFORM_ANTHROPIC_API_KEY: 'not a key' }))).toEqual({ code: 'BAD_VALUE' })
    expect(await json(await save('nonsense', {}))).toEqual({ code: 'BAD_VALUE' })
  })

  it('one Claude key turns on every AI feature, and removing it turns them off', async () => {
    const usage = { FAMILY_AI_USAGE_READY: process.env.FAMILY_AI_USAGE_READY, FAMILY_AI_USAGE_ROLLBACK_READY: process.env.FAMILY_AI_USAGE_ROLLBACK_READY }
    process.env.FAMILY_AI_USAGE_READY = process.env.FAMILY_AI_USAGE_ROLLBACK_READY = '1'
    try {
      expect(claudeAiDeploymentReady()).toBe(false)
      answer = () => Response.json({ data: [] })
      const key = `sk-ant-${'k'.repeat(30)}`
      expect((await save('anthropic', { PLATFORM_ANTHROPIC_API_KEY: key })).status).toBe(200)
      expect(claudeAiDeploymentReady()).toBe(true)
      expect([process.env.EVENT_IMPORT_ANTHROPIC_API_KEY, process.env.INVENTORY_SCAN_ANTHROPIC_API_KEY]).toEqual([key, key])
      await settings.DELETE(routeRequest('/api/platform/settings', { as: OWNER, method: 'DELETE', body: { service: 'anthropic' } }))
      expect(claudeAiDeploymentReady()).toBe(false)
    } finally {
      for (const [name, value] of Object.entries(usage)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })

  it('makes the calendar encryption key once and keeps it when a calendar is turned off', async () => {
    const google = { GOOGLE_CLIENT_ID: '123-abc.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secret-value' }
    expect((await save('google', google)).status).toBe(200)
    const { CALENDAR_TOKEN_KEY: key } = await readPlatformSettings(d1.db)
    expect(Buffer.from(key!, 'base64')).toHaveLength(32)
    await settings.DELETE(routeRequest('/api/platform/settings', { as: OWNER, method: 'DELETE', body: { service: 'google' } }))
    await save('microsoft', { MICROSOFT_CLIENT_ID: '00000000-0000-0000-0000-000000000000', MICROSOFT_CLIENT_SECRET: 'x' })
    expect((await readPlatformSettings(d1.db)).CALENDAR_TOKEN_KEY).toBe(key)
  })

  it('shows OpenAI the saved domain code as plain text', async () => {
    expect((await challenge.GET()).status).toBe(404)
    await save('chatgpt', { OPENAI_APPS_DOMAIN_CODE: 'code_123-abc' })
    const shown = await challenge.GET()
    expect([shown.status, shown.headers.get('content-type'), await shown.text()]).toEqual([200, 'text/plain; charset=utf-8', 'code_123-abc'])
  })

  async function makeSample() {
    const made = await sampleRoute.POST(routeRequest('/api/platform/sample-household', { as: OWNER, method: 'POST' }))
    expect(made.status).toBe(200)
    return (await json(made)) as { sample: { email: string; expiresAt: string }; password: string }
  }
  const sessionNumber = (id: string) => (d1.get('SELECT token_version FROM "User" WHERE id = ?', id) as { token_version: number }).token_version
  const signIn = (password: string) => login.POST(routeRequest('/api/auth/login', { method: 'POST', body: { email: SAMPLE_EMAIL, password } }))

  it('makes a filled sample household with a one-time password, and replaces both on request', async () => {
    const first = await makeSample()
    expect(first.password.length).toBeGreaterThanOrEqual(20)
    const signedIn = await signIn(first.password)
    expect(signedIn.status).toBe(200)
    const oldCookie = signedIn.headers.get('set-cookie')!.match(/session_token=[^;]+/)![0]
    const withOldCookie = async () => (await family.GET(routeRequest('/api/family', { headers: { cookie: oldCookie } }))).status
    expect(await withOldCookie()).toBe(200)
    expect(d1.count('User', 'family_id = ?', SAMPLE_FAMILY_ID)).toBe(3)
    expect(d1.count('Chore', 'family_id = ? AND title = ?', SAMPLE_FAMILY_ID, 'Tidy the playroom')).toBe(1)
    expect([d1.count('Event', 'family_id = ?', SAMPLE_FAMILY_ID), d1.count('FamilyMeal', 'family_id = ?', SAMPLE_FAMILY_ID), d1.count('PinnedNote', 'family_id = ?', SAMPLE_FAMILY_ID)]).toEqual([4, 4, 1])
    const shown = await json(await sampleRoute.GET(routeRequest('/api/platform/sample-household', { as: OWNER })))
    expect(shown).toEqual({ sample: first.sample })

    const second = await makeSample()
    expect((await signIn(first.password)).status).toBe(401)
    expect(await withOldCookie()).toBe(401)
    expect((await signIn(second.password)).status).toBe(200)
    expect(d1.count('Event', 'family_id = ?', SAMPLE_FAMILY_ID)).toBe(4)
  })

  it('the sample account cannot lock others out, email people or pull real accounts in', async () => {
    const { password } = await makeSample()
    const as = SAMPLE_USER_ID
    const tokenVersion = sessionNumber(SAMPLE_USER_ID)
    for (const response of [
      await changePassword.POST(routeRequest('/api/auth/change-password', { as, tokenVersion, method: 'POST', body: { currentPassword: password, newPassword: 'another-password' } })),
      await invites.POST(routeRequest('/api/family/invites', { as, tokenVersion, method: 'POST', body: { email: 'person@example.test', role: 'parent' } })),
      await users.DELETE(routeRequest('/api/users', { as, tokenVersion, method: 'DELETE', body: { password, confirmation: 'DELETE' } })),
      await family.DELETE(routeRequest('/api/family', { as, tokenVersion, method: 'DELETE', body: { familyId: SAMPLE_FAMILY_ID, password } })),
    ]) {
      expect(response.status).toBe(403)
    }
    d1.seed.user({ id: 'plat-loner', role: 'parent', family_id: null })
    const code = (d1.get('SELECT invite_code FROM "Family" WHERE id = ?', SAMPLE_FAMILY_ID) as { invite_code: string }).invite_code
    expect((await join.POST(routeRequest('/api/family/join', { as: 'plat-loner', method: 'POST', body: { inviteCode: code } }))).status).toBe(404)
    const reserved = await signup.POST(routeRequest('/api/auth/register', { method: 'POST', body: { email: SAMPLE_EMAIL, password: 'long-enough-password', name: 'X' } }))
    expect(reserved.status).toBe(400)
    // Its session is an ordinary parent's, so the owner page is closed to it too.
    expect((await settings.GET(routeRequest('/api/platform/settings', { as, tokenVersion }))).status).toBe(404)
  })

  async function connect(userId: string, resource: string) {
    const client = (await json(
      await register.POST(routeRequest('/api/mcp/oauth/register', { method: 'POST', body: { client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })),
    )) as { client_id: string }
    const verifier = randomBytes(32).toString('base64url')
    const query = { response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', resource }
    const started = await authorize.GET(routeRequest('/api/mcp/oauth/authorize', { query }))
    expect(started.headers.get('location')).toContain('/dashboard/connect-ai')
    const cookie = started.headers.get('set-cookie')!.match(new RegExp(`${PENDING_COOKIE}=([^;]+)`))![1]
    const allowed = await json(
      await consent.POST(routeRequest('/api/mcp/oauth/consent', { as: userId, tokenVersion: sessionNumber(userId), method: 'POST', body: { decision: 'allow' }, headers: { cookie: `${PENDING_COOKIE}=${cookie}` } })),
    )
    const code = new URL(allowed.redirect).searchParams.get('code')!
    const exchanged = await token.POST(
      new NextRequest('http://localhost/api/mcp/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT }).toString(),
      }),
    )
    return ((await json(exchanged)) as { access_token: string }).access_token
  }
  async function rpc(route: { POST: (request: NextRequest) => Promise<Response> }, bearer: string, method: string, params: Record<string, unknown> = {}) {
    const response = await route.POST(
      new NextRequest('http://localhost/mcp', { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }),
    )
    return { status: response.status, body: await json(response) }
  }

  it('each address describes itself, and the listed one has only named, hinted tools', async () => {
    const meta = async (path: string) => (await json(await prMeta.GET(new NextRequest(new URL(path, 'http://localhost'))))).resource
    expect(await meta('/.well-known/oauth-protected-resource/mcp')).toBe('http://localhost/mcp')
    expect(await meta('/.well-known/oauth-protected-resource/api/mcp')).toBe('http://localhost/api/mcp')
    expect(await meta('/.well-known/oauth-protected-resource')).toBe('http://localhost/api/mcp')
    const refused = await directoryMcp.POST(new NextRequest('http://localhost/mcp', { method: 'POST', body: '{}' }))
    expect(refused.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource/mcp"')

    const listed = await connect(OWNER, 'http://localhost/mcp')
    const tools = (await rpc(directoryMcp, listed, 'tools/list')).body.result.tools as Array<{ name: string; title: string; annotations: Record<string, boolean>; inputSchema: { properties: Record<string, unknown> } }>
    const names = tools.map((t) => t.name)
    for (const name of ['call_api', 'list_api_endpoints', 'describe_api_endpoint', 'list_messages', 'send_message', 'get_activity']) expect(names).not.toContain(name)
    for (const tool of tools) {
      expect(tool.title).toBeTruthy()
      expect(tool.name.length).toBeLessThanOrEqual(64)
      expect(Object.keys(tool.annotations).sort()).toEqual(['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint'])
      expect(tool.annotations.destructiveHint).toBe(/^(delete|remove)_/.test(tool.name))
      expect(tool.inputSchema.properties).not.toHaveProperty('query')
    }
    // Hidden tools cannot be called by name, and the connection does not open the full address.
    expect((await rpc(directoryMcp, listed, 'tools/call', { name: 'call_api', arguments: { method: 'GET', path: '/api/messages' } })).body.error.message).toContain('Unknown tool')
    expect((await rpc(fullMcp, listed, 'tools/list')).status).toBe(401)
    const full = await connect(OWNER, 'http://localhost/api/mcp')
    expect((await rpc(fullMcp, full, 'tools/list')).body.result.tools.length).toBeGreaterThan(tools.length)
    const owner = await rpc(fullMcp, full, 'tools/call', { name: 'call_api', arguments: { method: 'GET', path: '/api/platform/settings' } })
    expect(owner.body.result.structuredContent.status).toBe(403)
  })

  it('a reviewer can use every listed tool on the sample family, and sees nothing else', async () => {
    process.env.FAMILY_EVENT_PEOPLE_READY = '1' // on in wrangler.jsonc
    await makeSample()
    const bearer = await connect(SAMPLE_USER_ID, 'http://localhost/mcp')
    const used = new Set<string>()
    const seen: string[] = []
    const run = async (name: string, args: Record<string, unknown> = {}) => {
      const { result, error } = (await rpc(directoryMcp, bearer, 'tools/call', { name, arguments: args })).body
      expect([name, error, result?.isError, result?.isError ? result.structuredContent : null]).toEqual([name, undefined, false, null])
      used.add(name)
      seen.push(JSON.stringify(result))
      return result.structuredContent.body
    }
    const home = await run('get_household')
    expect(home.members.map((m: { name: string }) => m.name)).toEqual(['Leo', 'Mia', 'Sam Rivera'])
    expect(JSON.stringify(home)).not.toMatch(/invite_code|@review\.invalid/)
    const leo = home.members[0].id
    expect((await run('search', { q: 'soccer' })).results).toHaveLength(1)

    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString()
    await run('create_chore', { title: 'Set the table', assigned_to: leo, due_date: soon })
    const chores = (await run('list_chores', { assigned_to: leo })).chores as Array<{ id: string; title: string }>
    const chore = chores.find((c) => c.title === 'Set the table')!
    await run('update_chore', { choreId: chore.id, title: 'Set the big table' })
    await run('complete_chore', { choreId: chore.id })
    await run('delete_chore', { choreId: chores.find((c) => c.title === 'Tidy the playroom')!.id })

    await run('create_event', { title: 'Dentist', start_time: soon, event_type: 'appointment', people: [leo] })
    const events = (await run('list_events', { upcoming: true })).events as Array<{ id: string; title: string }>
    const dentist = events.find((e) => e.title === 'Dentist')!
    await run('update_event', { eventId: dentist.id, location: 'Main Street' })
    await run('list_events', { start: new Date().toISOString(), end: new Date(Date.now() + 7 * 86_400_000).toISOString() })
    await run('delete_event', { eventId: dentist.id })

    const lists = (await run('list_lists')).lists as Array<{ id: string }>
    const items = (await run('get_list_items', { listId: lists[0].id })).items as Array<{ id: string }>
    expect(items).toHaveLength(5)
    await run('update_list_item', { itemId: items[0].id, checked: true })
    await run('remove_list_item', { itemId: items[1].id })
    await run('create_list', { name: 'Camping', type: 'todo' })
    await run('add_list_item', { listId: lists[0].id, content: 'Eggs' })

    await run('create_note', { title: 'Alarm', body: 'Set it at 9' })
    await run('list_notes')
    await run('plan_meal', { date: soon.slice(0, 10), meal_type: 'lunch', recipe_name: 'Soup' })
    const meals = (await run('list_meals')).meals as Array<{ id: string; recipe_name: string }>
    await run('remove_meal', { mealId: meals.find((m) => m.recipe_name === 'Soup')!.id })

    const tools = (await rpc(directoryMcp, bearer, 'tools/list')).body.result.tools as Array<{ name: string }>
    expect(tools.map((t) => t.name).filter((name) => !used.has(name))).toEqual([])
    expect(seen.join()).not.toContain('REAL note')

    // Turning it off deletes the family and ends the connection at once.
    expect((await sampleRoute.DELETE(routeRequest('/api/platform/sample-household', { as: OWNER, method: 'DELETE' }))).status).toBe(200)
    expect((await rpc(directoryMcp, bearer, 'tools/list')).status).toBe(401)
    expect([d1.count('User', 'family_id = ?', SAMPLE_FAMILY_ID), d1.count('Chore', 'family_id = ?', SAMPLE_FAMILY_ID), d1.count('PinnedNote', 'id = ?', 'plat-note')]).toEqual([0, 0, 1])
  })

  it('ends by itself after its last day', async () => {
    const { password } = await makeSample()
    const bearer = await connect(SAMPLE_USER_ID, 'http://localhost/mcp')
    expect((await rpc(directoryMcp, bearer, 'tools/list')).status).toBe(200)
    await writePlatformSettings(d1.db, { SAMPLE_HOUSEHOLD_EXPIRES_AT: new Date(Date.now() - 1000).toISOString() })
    expect((await signIn(password)).status).toBe(401)
    expect((await rpc(directoryMcp, bearer, 'tools/list')).status).toBe(401)
    await ensurePlatformSettings()
    expect((await json(await sampleRoute.GET(routeRequest('/api/platform/sample-household', { as: OWNER })))).sample).toBeNull()
    expect(d1.count('User', 'id = ?', SAMPLE_USER_ID)).toBe(0)
  })
})
