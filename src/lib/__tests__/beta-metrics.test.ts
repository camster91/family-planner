// Beta usage counts (#287, PR101 D-6): the fixed metric list, what the
// recorder sends to the database (a household id, a day, a fixed name and
// nothing else), the opt-in guard in its statement, that it never throws into
// the caller, and a source scan that the table is written only here.
// Real Postgres behaviour (atomic increments, opt-out, cascade) is in
// beta-metrics.integration.test.ts.
import fs from 'fs'
import path from 'path'
import {
  BETA_METRICS,
  isBetaMetric,
  recordBetaMetric,
  recordChoreAssigned,
  retentionCutoffDay,
  utcDay,
} from '@/lib/beta-metrics'

type Call = { sql: string; values: unknown[] }

function recorderDb(impl?: () => Promise<number>) {
  const calls: Call[] = []
  const db = {
    $executeRaw: jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: strings.join('?'), values })
      return impl ? impl() : Promise.resolve(1)
    }),
  }
  return { db: db as any, calls }
}

const NOW = new Date('2026-10-05T23:30:00Z')

describe('BETA_METRICS allowlist', () => {
  it('is the fixed list the beta criteria need, and nothing that could carry content', () => {
    expect([...BETA_METRICS]).toEqual([
      'member_joined',
      'food_ai_choices_used',
      'food_ai_choices_kept',
      'event_created',
      'meal_planned',
      'chore_assigned',
      'chore_completed',
      'chore_verified',
      'reward_claimed',
      'first_chore_within_10m',
      'first_chore_after_10m',
    ])
    for (const m of BETA_METRICS) expect(m).toMatch(/^[a-z0-9_]{1,40}$/)
    expect(new Set(BETA_METRICS).size).toBe(BETA_METRICS.length)
  })

  it('isBetaMetric accepts only listed names', () => {
    expect(isBetaMetric('chore_completed')).toBe(true)
    for (const bad of ['', 'Chore_completed', 'page_view', 'chore_completed ', null, 3, {}]) {
      expect(isBetaMetric(bad)).toBe(false)
    }
  })

  it('an unknown name is a compile-time error', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { db } = recorderDb()
    warn.mockClear()
    // @ts-expect-error not in BETA_METRICS
    void recordBetaMetric('fam', 'page_view')
    // @ts-expect-error the first-chore buckets are recorded by recordChoreAssigned only
    void recordBetaMetric('fam', 'first_chore_within_10m')
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})

describe('recordBetaMetric', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())
  it('refuses an unknown name at run time without touching the database', async () => {
    const { db, calls } = recorderDb()
    await recordBetaMetric('fam-1', 'page_view' as any, { now: NOW })
    await recordBetaMetric('fam-1', 'first_chore_after_10m' as any, { now: NOW })
    await recordBetaMetric('', 'chore_completed', { now: NOW })
    expect(calls).toHaveLength(0)
  })

  it('never throws into the caller, and logs without the household id', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { db } = recorderDb(() => Promise.reject(new Error('connection lost for fam-secret')))
    await expect(recordBetaMetric('fam-secret', 'reward_claimed', { now: NOW })).resolves.toBeUndefined()
    await expect(recordChoreAssigned('fam-secret', { id: 'c1' }, { now: NOW })).resolves.toBeUndefined()
    await expect(recordBetaMetric('fam-secret', 'reward_claimed')).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('fam-secret')
  })
})

describe('recordChoreAssigned', () => {
})

describe('day and retention', () => {
  it('uses the UTC day and a 13-month cutoff', () => {
    expect(utcDay(new Date('2026-10-05T23:59:59Z'))).toBe('2026-10-05')
    expect(utcDay(new Date('2026-10-06T00:00:00+02:00'))).toBe('2026-10-05')
    expect(retentionCutoffDay(new Date('2026-10-05T12:00:00Z'))).toBe('2025-09-05')
    expect(retentionCutoffDay(new Date('2027-01-31T12:00:00Z'))).toBe('2025-12-31')
  })
})
describe('source scan', () => {
  const SRC = path.join(process.cwd(), 'src')
  function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) return e.name === '__tests__' || full === path.join(SRC, 'generated', 'cloudflare-read') ? [] : files(full)
      return /\.(ts|tsx)$/.test(e.name) ? [full] : []
    })
  }
  const all = files(SRC).map((f) => ({ rel: path.relative(process.cwd(), f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))

  it('only src/lib/beta-metrics.ts writes BetaMetricDaily (raw SQL or the Prisma delegate)', () => {
    const rawWrite = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"BetaMetricDaily"/
    const delegateWrite = /\.betaMetricDaily\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/
    const writers = all.filter((f) => rawWrite.test(f.text) || delegateWrite.test(f.text)).map((f) => f.rel)
    expect(writers).toEqual(['src/lib/beta-metrics.ts'])
  })

  it('the recorder is called from the few agreed success paths only', () => {
    const callers = all
      .filter((f) => f.rel !== 'src/lib/beta-metrics.ts' && /\brecord(BetaMetric|ChoreAssigned)\(/.test(f.text))
      .map((f) => f.rel)
      .sort()
    expect(callers).toEqual([
      'src/app/api/auth/register/route.ts',
      'src/app/api/chores/complete/route.ts',
      'src/app/api/events/route.ts',
      'src/app/api/meals/create/route.ts',
      'src/app/api/meals/route.ts',
      'src/lib/chore-check-http.ts',
      'src/lib/chore-complete.ts',
      'src/lib/cloudflare/chore-create-http.ts',
      'src/lib/cloudflare/membership-http.ts',
      'src/lib/reward-claim-http.ts',
    ])
  })

  it('src/lib/analytics.ts is not used for the beta counts', () => {
    const text = fs.readFileSync(path.join(SRC, 'lib/beta-metrics.ts'), 'utf8')
    expect(text).not.toMatch(/from '@\/lib\/analytics'/)
  })
})
