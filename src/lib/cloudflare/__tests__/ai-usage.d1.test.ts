// Content-free AI usage reservations on D1 (ported from the PostgreSQL
// src/lib/__tests__/ai-usage.integration.test.ts). The real migrations run on
// node:sqlite; the cap predicates live in the reservation INSERT itself, so
// concurrent reservations at a one-call limit admit exactly one.
// No provider is called. The workerd fixture (scripts/cloudflare/fixtures/
// ai-usage.ts) covers the daily cap, policy revisions and settlement; this
// suite adds concurrency, household isolation, export/erasure, provider
// rebinding and finalize-once.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import { encryptSecret } from '@/lib/secret-box'
import { defaultAiUsagePolicy } from '@/lib/ai-usage-contract'
import { aiConfigHash } from '@/lib/ai-usage-hash'
import {
  createD1AiUsageJob,
  exportD1AiUsage,
  readD1AiUsageDays,
  reserveD1AiUsage,
  saveD1AiUsagePolicy,
} from '../ai-usage'

jest.setTimeout(30_000)

const config = {
  apiKey: 'fabricated-private-fixture-key',
  baseUrl: 'https://example.invalid',
  model: 'fixture-model',
  userSuppliedUrl: true,
}
const input = { inputBytes: 100, maxOutputTokens: 1300 }

describe('D1 AI content-free quota reservations and lifecycle', () => {
  const env = process.env
  let d1: SqliteD1
  let n = 0

  beforeEach(() => {
    process.env = { ...env, FAMILY_AI_USAGE_READY: '1', FAMILY_AI_USAGE_ROLLBACK_READY: '1' }
    delete process.env.FAMILY_AI_PROVIDER_DISABLED
    d1 = createSqliteD1()
  })
  afterEach(() => d1.sql.close())
  afterAll(() => {
    process.env = env
  })

  function fixture() {
    n += 1
    const familyId = `ai-qa-family-${n}`
    const userId = `ai-qa-user-${n}`
    d1.insert('Family', {
      id: familyId,
      name: 'Isolated AI fixture',
      invite_code: `ai-qa-invite-${n}`,
      capture_ai_key_enc: encryptSecret(config.apiKey),
      capture_ai_base_url: config.baseUrl,
      capture_ai_model: config.model,
    })
    d1.insert('User', { id: userId, family_id: familyId, name: 'Fixture parent', email: `${userId}@example.invalid`, role: 'parent' })
    return { actor: { userId, familyId, role: 'parent', generation: 0 } }
  }

  it('allows only one concurrent reservation at a one-call household limit and retains it after account erasure', async () => {
    const { actor } = fixture()
    const foreign = fixture()
    expect(await saveD1AiUsagePolicy(d1.db, actor.familyId, 0, { ...defaultAiUsagePolicy, dailyLimit: 1 }, config)).toBe(1)

    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () => reserveD1AiUsage(d1.db, actor, config, 'assistant', input)),
    )
    expect(attempts.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    for (const item of attempts) if (item.status === 'rejected') expect(item.reason.status).toBe(429)

    // A member of one household cannot reserve against another household.
    await expect(
      reserveD1AiUsage(d1.db, { ...actor, familyId: foreign.actor.familyId }, config, 'assistant', input),
    ).rejects.toMatchObject({ status: 409 })
    expect(await readD1AiUsageDays(d1.db, foreign.actor.familyId)).toEqual([])

    const exported = await exportD1AiUsage(d1.db, actor.userId, actor.familyId, 'parent')
    expect(exported?.ownRequests).toHaveLength(1)
    expect(JSON.stringify(exported)).not.toMatch(/fabricated-private-fixture-key|example.invalid|priced_config_hash/)

    d1.run('DELETE FROM "User" WHERE id = ?', actor.userId)
    expect(d1.all('SELECT user_id FROM "AiUsageRequest" WHERE family_id = ?', actor.familyId)).toEqual([{ user_id: null }])
    expect((await readD1AiUsageDays(d1.db, actor.familyId))[0].attempts).toBe(1)

    d1.run('DELETE FROM "Family" WHERE id = ?', actor.familyId)
    expect(await readD1AiUsageDays(d1.db, actor.familyId)).toEqual([])
  })

  it('binds rates to the reviewed provider and withholds budget admission after provider changes', async () => {
    const { actor } = fixture()
    const policy = {
      ...defaultAiUsagePolicy,
      monthlyBudgetMicrousd: '1000000',
      inputRateMicrousdPerMillion: '1000000',
      outputRateMicrousdPerMillion: '2000000',
    }
    expect(await saveD1AiUsagePolicy(d1.db, actor.familyId, 0, policy, config)).toBe(1)
    // A stale revision is refused (lost-update protection).
    expect(await saveD1AiUsagePolicy(d1.db, actor.familyId, 0, policy, config)).toBeNull()
    expect(aiConfigHash({ ...config, model: 'changed' })).not.toBe(aiConfigHash(config))

    d1.run('UPDATE "Family" SET capture_ai_model = ? WHERE id = ?', 'changed', actor.familyId)
    await expect(
      reserveD1AiUsage(d1.db, actor, { ...config, model: 'changed' }, 'assistant', input),
    ).rejects.toMatchObject({ code: 'AI_PRICE_UNAVAILABLE' })
    expect(await readD1AiUsageDays(d1.db, actor.familyId)).toEqual([])
  })

  it('withholds a reply after a policy change and finalizes a reservation only once', async () => {
    const { actor } = fixture()
    const job = createD1AiUsageJob(d1.db, actor, config, 'assistant')
    if (!job) throw new Error('Expected adopted usage controller')
    await job.observer.start(input)
    job.observer.reported({ inputTokens: 12, outputTokens: 30 })
    expect(await job.replyAllowed()).toBe(true)

    expect(await saveD1AiUsagePolicy(d1.db, actor.familyId, 0, { ...defaultAiUsagePolicy, enabled: false }, config)).toBe(1)
    expect(await job.replyAllowed()).toBe(false)
    await job.finish(409)
    await job.finish(200)

    const days = await readD1AiUsageDays(d1.db, actor.familyId)
    expect(days[0]).toMatchObject({
      attempts: 1,
      accepted: 0,
      refused: 1,
      unfinished: 0,
      inputTokens: '12',
      outputTokens: '30',
      unknownCostCalls: 1,
    })
  })
})
