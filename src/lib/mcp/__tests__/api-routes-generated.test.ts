// The MCP endpoint catalog must match src/app/api. If this fails, run:
//   node scripts/mcp/generate-api-routes.mjs
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { API_ROUTES } from '../api-routes.generated'
import { blockedReason, matchRoute } from '../dispatch'

describe('MCP API route catalog', () => {
  it('is up to date with src/app/api', () => {
    const script = path.join(__dirname, '../../../../scripts/mcp/generate-api-routes.mjs')
    expect(() => execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' })).not.toThrow()
  })

  it('matches concrete paths, preferring static segments', () => {
    expect(matchRoute('/api/notes/abc')?.entry.path).toBe('/api/notes/[id]')
    expect(matchRoute('/api/notes/abc')?.params).toEqual({ id: 'abc' })
    expect(matchRoute('/api/notes/create/receipt')?.entry.path).toBe('/api/notes/create/receipt')
    expect(matchRoute('/api/does-not-exist')).toBeNull()
  })

  it('blocks account, device, cron and connection routes', () => {
    for (const p of ['/api/auth/login', '/api/users/deletion', '/api/device/me', '/api/cron/recurring-chores', '/api/mcp/connections', '/api/upload']) {
      expect(blockedReason(p)).not.toBeNull()
    }
    expect(blockedReason('/api/budget/transactions')).toBeNull()
    expect(API_ROUTES.length).toBeGreaterThan(200)
  })
})
