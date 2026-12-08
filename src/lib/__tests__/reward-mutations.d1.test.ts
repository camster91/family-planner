// Receipt-safe Rewards mutations on D1 (ported from
// reward-mutations.integration.test.ts) through the real HTTP routes: the
// reward/XP change, its notification rows and its receipt commit in one native
// batch, so a refused command stores no receipt, concurrent same-key claims
// charge XP once, and replays re-check role, membership and feature state.
//
// D1 notifications are Notification rows written in the same batch (not the
// Postgres notificationServiceServer transport), so fanout is asserted by
// counting rows.
jest.mock('@/lib/beta-metrics', () => ({
  ...jest.requireActual('@/lib/beta-metrics'),
  recordBetaMetric: jest.fn(async () => undefined),
}))

import crypto from 'node:crypto'
import { json, routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { recordBetaMetric } from '@/lib/beta-metrics'
import { hashIdempotentRequest } from '@/lib/idempotency-hash'
import { IDEMPOTENCY_TTL_MS } from '@/lib/idempotency-key'
import { POST as CREATE } from '@/app/api/rewards/route'
import { POST as CLAIM } from '@/app/api/rewards/claim/route'
import { POST as APPROVE } from '@/app/api/rewards/approve/route'

const FAMILY_A = 'reward-int-family-a'
const FAMILY_B = 'reward-int-family-b'
const PARENT_A = 'reward-int-parent-a'
const TEEN_A = 'reward-int-teen-a'
const CHILD_A = 'reward-int-child-a'
const PARENT_B = 'reward-int-parent-b'
const FEATURES_ON = { gamification: true, rewards: true }

describe('Rewards mutations on D1', () => {
  const d1 = useD1()

  beforeEach(() => {
    ;(recordBetaMetric as jest.Mock).mockClear()
    d1.seed.household({
      id: FAMILY_A,
      features: FEATURES_ON,
      members: [
        { id: PARENT_A, role: 'parent', name: 'Parent A', xp: 500 },
        { id: TEEN_A, role: 'teen', name: 'Teen A', xp: 500 },
        { id: CHILD_A, role: 'child', name: 'Child A', xp: 500 },
      ],
    })
    d1.seed.household({ id: FAMILY_B, features: FEATURES_ON, members: [{ id: PARENT_B, role: 'parent', name: 'Parent B', xp: 500 }] })
  })

  const post = (handler: typeof CREATE, path: string, as: string, body: unknown, key: string) =>
    handler(routeRequest(path, { as, body, headers: { 'Idempotency-Key': key } }))
  const create = (as: string, body: unknown, key = crypto.randomUUID()) => post(CREATE, '/api/rewards', as, body, key)
  const claim = (as: string, rewardId: string, key = crypto.randomUUID()) => post(CLAIM, '/api/rewards/claim', as, { rewardId }, key)
  const approve = (as: string, rewardId: string, key = crypto.randomUUID()) => post(APPROVE, '/api/rewards/approve', as, { rewardId }, key)
  const xp = (id: string) => d1.get<{ xp: number }>('SELECT xp FROM "User" WHERE id = ?', id)!.xp
  const reward = (id: string) => d1.get<Record<string, unknown>>('SELECT status, is_active, claimed_by, approved FROM "Reward" WHERE id = ?', id)
  const receipts = (key: string) => d1.count('IdempotencyRecord', 'key = ?', key)
  const notifications = () => d1.count('Notification', 'action_url LIKE ?', '/dashboard/rewards%')
  const fixtureReward = (id: string, status = 'available', cost = 10, isActive = true) =>
    d1.insert('Reward', {
      id,
      family_id: FAMILY_A,
      name: id,
      cost,
      icon: 'gift',
      status,
      is_active: isActive,
      created_by: PARENT_A,
      claimed_by: status === 'claimed' ? CHILD_A : null,
      claimed_at: status === 'claimed' ? new Date() : null,
    })
  const receiptBody = (key: string) =>
    JSON.parse(d1.get<{ b: string }>('SELECT response_body AS b FROM "IdempotencyRecord" WHERE family_id = ? AND key = ? AND response_status = 200', FAMILY_A, key)!.b)

  it('commits a create and its receipt together, and stores nothing for a refused claim', async () => {
    const createKey = crypto.randomUUID()
    expect((await create(PARENT_A, { name: 'Atomic reward', cost: 25, icon: 'gift' }, createKey)).status).toBe(200)
    expect(d1.count('Reward', 'family_id = ?', FAMILY_A)).toBe(1)
    expect(d1.count('IdempotencyRecord', 'family_id = ? AND response_status = 200', FAMILY_A)).toBe(1)
    const stored = receiptBody(createKey)
    expect(stored.reward.created_by).toBe(PARENT_A)

    fixtureReward('reward-int-too-expensive', 'available', 900)
    d1.run('UPDATE "User" SET xp = 10 WHERE id = ?', CHILD_A)
    const key = crypto.randomUUID()
    const refused = await json(await claim(CHILD_A, 'reward-int-too-expensive', key))
    expect(refused.status).toBe(400)
    expect(xp(CHILD_A)).toBe(10)
    expect(reward('reward-int-too-expensive')).toMatchObject({ status: 'available' })
    expect(receipts(key)).toBe(0)
  })

  it('replays create without a second row and rejects changed body or an active receipt', async () => {
    const key = crypto.randomUUID()
    const body = { name: 'Replay once', cost: 15, icon: 'gift' }
    expect((await create(PARENT_A, body, key)).status).toBe(200)
    const retry = await create(PARENT_A, body, key)
    expect(retry.status).toBe(200)
    expect(retry.headers.get('Idempotency-Replayed')).toBe('true')
    expect(d1.count('Reward', 'family_id = ? AND name = ?', FAMILY_A, body.name)).toBe(1)

    expect((await create(PARENT_A, { ...body, cost: 16 }, key)).status).toBe(422)

    const pendingKey = crypto.randomUUID()
    d1.insert('IdempotencyRecord', {
      id: 'reward-int-pending',
      scope: `user:${PARENT_A}`,
      key: pendingKey,
      family_id: FAMILY_A,
      user_id: PARENT_A,
      action: 'reward.create',
      request_hash: hashIdempotentRequest('reward.create', body),
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    })
    const pending = await json(await create(PARENT_A, body, pendingKey))
    expect(pending.status).toBe(409)
    expect(pending.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS')
  })

  it('charges XP once for concurrent same-key claims and preserves the replay envelope', async () => {
    const rewardId = 'reward-int-concurrent-claim'
    fixtureReward(rewardId, 'available', 100)
    const key = crypto.randomUUID()
    const responses = await Promise.all(Array.from({ length: 6 }, () => claim(CHILD_A, rewardId, key)))
    const successful = responses.filter((r) => r.status === 200)
    const inProgress = responses.filter((r) => r.status === 409)
    expect(successful.length).toBeGreaterThanOrEqual(1)
    expect(inProgress.length + successful.length).toBe(responses.length)
    expect(successful.filter((r) => r.headers.get('Idempotency-Replayed') !== 'true')).toHaveLength(1)

    const bodies = await Promise.all(successful.map(async (r) => (await json(r)).body))
    const fresh = bodies.find((_, i) => successful[i].headers.get('Idempotency-Replayed') !== 'true')
    expect(fresh).toMatchObject({ reward: { id: rewardId, status: 'claimed', claimed_by: CHILD_A, cost: 100 }, xp: 400 })
    for (const body of bodies) expect(body).toEqual(fresh)
    for (const r of inProgress) expect((await json(r)).body).toMatchObject({ error: { code: 'IDEMPOTENCY_IN_PROGRESS', retryable: true } })

    expect(xp(CHILD_A)).toBe(400)
    expect(reward(rewardId)).toMatchObject({ status: 'claimed', claimed_by: CHILD_A })
    expect(d1.count('IdempotencyRecord', 'family_id = ? AND key = ? AND response_status = 200', FAMILY_A, key)).toBe(1)

    const replay = await claim(CHILD_A, rewardId, key)
    expect(replay.status).toBe(200)
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true')
    expect((await json(replay)).body).toEqual(fresh)
    expect(xp(CHILD_A)).toBe(400)
    expect(recordBetaMetric).toHaveBeenCalledTimes(1)
  })

  it('refuses inactive fresh claims, retries after reactivation, and replays a committed claim after deactivation', async () => {
    const inactiveId = 'reward-int-inactive'
    fixtureReward(inactiveId, 'available', 10, false)
    const inactiveKey = crypto.randomUUID()
    const refused = await json(await claim(CHILD_A, inactiveId, inactiveKey))
    expect(refused).toEqual({ status: 400, body: { error: 'Reward is not available' } })
    expect(reward(inactiveId)).toMatchObject({ status: 'available', is_active: 0 })
    expect(xp(CHILD_A)).toBe(500)
    expect(receipts(inactiveKey)).toBe(0)

    d1.run('UPDATE "Reward" SET is_active = 1 WHERE id = ?', inactiveId)
    const retried = await claim(CHILD_A, inactiveId, inactiveKey)
    expect(retried.status).toBe(200)
    expect(retried.headers.get('Idempotency-Replayed')).toBeNull()
    expect(reward(inactiveId)).toMatchObject({ status: 'claimed', claimed_by: CHILD_A })
    expect(xp(CHILD_A)).toBe(490)

    const committedId = 'reward-int-deactivated-after-claim'
    fixtureReward(committedId, 'available', 10)
    const committedKey = crypto.randomUUID()
    expect((await claim(CHILD_A, committedId, committedKey)).status).toBe(200)
    d1.run('UPDATE "Reward" SET is_active = 0 WHERE id = ?', committedId)
    const replay = await claim(CHILD_A, committedId, committedKey)
    expect(replay.status).toBe(200)
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true')
    expect(reward(committedId)).toMatchObject({ status: 'claimed', is_active: 0 })
    expect(xp(CHILD_A)).toBe(480)
  })

  it('transitions approval once and notifies the claimant once', async () => {
    const rewardId = 'reward-int-approval'
    fixtureReward(rewardId, 'claimed', 10, false)
    const approvalKey = crypto.randomUUID()
    expect((await approve(PARENT_A, rewardId, approvalKey)).status).toBe(200)
    const retry = await approve(PARENT_A, rewardId, approvalKey)
    expect(retry.status).toBe(200)
    expect(retry.headers.get('Idempotency-Replayed')).toBe('true')
    expect(d1.count('Notification', 'user_id = ? AND action_url = ?', CHILD_A, `/dashboard/rewards?focus=${rewardId}`)).toBe(1)
    expect(reward(rewardId)).toMatchObject({ status: 'redeemed', approved: 1 })

    expect((await approve(PARENT_A, rewardId)).status).toBe(400)
    expect(d1.count('Notification', 'user_id = ?', CHILD_A)).toBe(1)
  })

  it('rechecks role, household membership, and effective feature state before replay', async () => {
    const key = crypto.randomUUID()
    const body = { name: 'Authority replay', cost: 20, icon: 'gift' }
    expect((await create(PARENT_A, body, key)).status).toBe(200)
    const created = () => d1.count('Reward', 'family_id = ? AND name = ?', FAMILY_A, body.name)

    // The session is checked against the User row, so a changed role or
    // household is refused before any receipt is read.
    d1.run('UPDATE "User" SET role = ? WHERE id = ?', 'teen', PARENT_A)
    const downgraded = await create(PARENT_A, body, key)
    expect([401, 403]).toContain(downgraded.status)
    expect(downgraded.headers.get('Idempotency-Replayed')).toBeNull()
    expect(created()).toBe(1)

    d1.run('UPDATE "User" SET role = ?, family_id = ? WHERE id = ?', 'parent', FAMILY_B, PARENT_A)
    const moved = await create(PARENT_A, body, key)
    expect(moved.status).toBeGreaterThanOrEqual(400)
    expect(moved.headers.get('Idempotency-Replayed')).toBeNull()
    expect(d1.count('Reward', 'family_id = ?', FAMILY_B)).toBe(0)

    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', FAMILY_A, PARENT_A)
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ gamification: false, rewards: true }), FAMILY_A)
    const disabled = await create(PARENT_A, body, key)
    expect(disabled.status).toBe(403)
    expect(created()).toBe(1)
  })

  it('proves the HTTP create -> claim -> approve flow and one fanout per fresh key', async () => {
    const createKey = crypto.randomUUID()
    const created = await json(await create(PARENT_A, { name: 'Route integration reward', cost: 100, icon: 'gift' }, createKey))
    expect(created.status).toBe(200)
    const rewardId = created.body.reward.id as string
    // "New reward" goes to the two other members.
    expect(notifications()).toBe(2)
    const createdReplay = await create(PARENT_A, { name: 'Route integration reward', cost: 100, icon: 'gift' }, createKey)
    expect(createdReplay.headers.get('Idempotency-Replayed')).toBe('true')
    expect(notifications()).toBe(2)

    // Another household's parent: 403 as on PostgreSQL (requireFamilyMatch);
    // an unknown reward stays 404. Neither writes anything.
    expect((await claim(PARENT_B, rewardId, crypto.randomUUID())).status).toBe(403)
    expect((await claim(PARENT_B, 'missing-reward', crypto.randomUUID())).status).toBe(404)
    expect(d1.count('IdempotencyRecord', 'family_id = ?', FAMILY_B)).toBe(0)

    const claimKey = crypto.randomUUID()
    const claimed = await json(await claim(CHILD_A, rewardId, claimKey))
    expect(claimed.status).toBe(200)
    expect(claimed.body.xp).toBe(400)
    expect(recordBetaMetric).toHaveBeenCalledTimes(1)
    expect(notifications()).toBe(3)
    const claimedReplay = await claim(CHILD_A, rewardId, claimKey)
    expect(claimedReplay.headers.get('Idempotency-Replayed')).toBe('true')
    expect((await json(claimedReplay)).body.xp).toBe(400)
    expect(recordBetaMetric).toHaveBeenCalledTimes(1)
    expect(notifications()).toBe(3)

    const approveKey = crypto.randomUUID()
    const approved = await json(await approve(PARENT_A, rewardId, approveKey))
    expect(approved.status).toBe(200)
    expect(approved.body.reward.status).toBe('redeemed')
    expect(notifications()).toBe(4)
    const approvedReplay = await approve(PARENT_A, rewardId, approveKey)
    expect(approvedReplay.headers.get('Idempotency-Replayed')).toBe('true')
    expect(notifications()).toBe(4)

    expect(d1.count('Reward', 'family_id = ?', FAMILY_A)).toBe(1)
    expect(xp(CHILD_A)).toBe(400)
    expect(reward(rewardId)).toMatchObject({ status: 'redeemed', approved: 1 })
    expect(d1.count('IdempotencyRecord', 'family_id = ? AND response_status = 200', FAMILY_A)).toBe(3)
    // Nothing reached the other household.
    expect(d1.count('Notification', 'user_id = ?', PARENT_B)).toBe(0)
  })
})
