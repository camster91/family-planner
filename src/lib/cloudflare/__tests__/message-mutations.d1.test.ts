// Private message sends on D1 (ported from the PostgreSQL
// src/lib/__tests__/message-mutations.integration.test.ts): keyed
// convergence, replay authority, household isolation for pickups and
// attachments, and attachment draft ownership. Real migrations on node:sqlite;
// an in-memory object store stands in for the private R2 bucket.
//
// D1 difference: a sender who has left the household gets 401 (the D1 actor
// check is the session authority), where the Postgres helper answered 404.
import { createSqliteD1, type SqliteD1 } from '@/__tests__/helpers/d1-harness'
import type { MessageWriteBody } from '@/lib/message-mutations'
import type { PrivateObjectStore } from '../storage'
import { sendD1Message } from '../messages'
import { storeD1MessageAttachment } from '../message-attachments'

jest.setTimeout(30_000)

const FAMILY_A = 'messages-int-family-a'
const FAMILY_B = 'messages-int-family-b'
const PARENT_A = 'messages-int-parent-a'
const CHILD_A = 'messages-int-child-a'
const PARENT_B = 'messages-int-parent-b'
const PICKUP_A = 'messages-int-pickup-a'
const PICKUP_B = 'messages-int-pickup-b'

const actorA = { userId: PARENT_A, familyId: FAMILY_A, role: 'parent', generation: 0 }
const actorChildA = { userId: CHILD_A, familyId: FAMILY_A, role: 'child', generation: 0 }
const actorB = { userId: PARENT_B, familyId: FAMILY_B, role: 'parent', generation: 0 }

const body = (overrides: Partial<MessageWriteBody> = {}): MessageWriteBody => ({
  content: 'Leaving now',
  type: 'text',
  attachment_ids: [],
  ...overrides,
})

function memoryBucket(): PrivateObjectStore {
  const objects = new Map<string, Uint8Array>()
  return {
    head: async (key: string) => (objects.has(key) ? ({ key } as never) : null),
    get: async (key: string) => (objects.has(key) ? ({ key } as never) : null),
    put: async (key: string, value: unknown) => {
      objects.set(key, value as Uint8Array)
      return { key } as never
    },
    delete: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key)
    },
  } as unknown as PrivateObjectStore
}

describe('message mutations on D1', () => {
  let d1: SqliteD1
  let bucket: PrivateObjectStore

  beforeEach(() => {
    d1 = createSqliteD1()
    bucket = memoryBucket()
    d1.insert('Family', [
      { id: FAMILY_A, name: 'Message integration A', invite_code: 'msg-invite-a', features: { messages: true } },
      { id: FAMILY_B, name: 'Message integration B', invite_code: 'msg-invite-b', features: { messages: false } },
    ])
    d1.insert('User', [
      { id: PARENT_A, email: 'parent-a@example.test', name: 'Parent A', role: 'parent', family_id: FAMILY_A },
      { id: CHILD_A, email: 'child-a@example.test', name: 'Child A', role: 'child', family_id: FAMILY_A },
      { id: PARENT_B, email: 'parent-b@example.test', name: 'Parent B', role: 'parent', family_id: FAMILY_B },
    ])
    d1.insert('Pickup', [
      { id: PICKUP_A, family_id: FAMILY_A, title: 'Family A pickup', pickup_time: new Date('2026-10-18T15:00:00.000Z'), created_by: PARENT_A },
      { id: PICKUP_B, family_id: FAMILY_B, title: 'Family B pickup', pickup_time: new Date('2026-10-18T16:00:00.000Z'), created_by: PARENT_B },
    ])
  })
  afterEach(() => d1.sql.close())

  const send = (actor: typeof actorA, messageBody: MessageWriteBody, key: string | null) =>
    sendD1Message(actor, messageBody, key, d1.db)
  const messages = (familyId: string) => d1.count('Message', 'family_id = ?', familyId)
  const upload = (familyId: string, userId: string, bytes: Uint8Array) =>
    storeD1MessageAttachment({ familyId, userId, generation: 0, bytes, contentType: 'image/png', ext: 'png', bucket, database: d1.db })

  it('converges concurrent same-key sends to one message and one receipt', async () => {
    const requestKey = 'messages-int-concurrent'
    const settled = await Promise.allSettled(Array.from({ length: 8 }, () => send(actorA, body(), requestKey)))
    const results = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    for (const r of settled) if (r.status === 'rejected') expect(r.reason.code).toBe('IDEMPOTENCY_IN_PROGRESS')
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((r) => r.status === 200)).toBe(true)
    expect(results.filter((r) => !r.replayed)).toHaveLength(1)
    expect(new Set(results.map((r) => (r.body as { message: { id: string } }).message.id)).size).toBe(1)
    expect(messages(FAMILY_A)).toBe(1)
    expect(d1.count('IdempotencyRecord', 'family_id = ? AND key = ? AND response_status = 200', FAMILY_A, requestKey)).toBe(1)
  })

  it('replays only while the actor still belongs to an enabled household', async () => {
    const requestKey = 'messages-int-authority'
    expect((await send(actorA, body({ content: 'once' }), requestKey)).status).toBe(200)

    d1.run('UPDATE "User" SET family_id = NULL WHERE id = ?', PARENT_A)
    const removed = await send(actorA, body({ content: 'once' }), requestKey)
    expect(removed.status).toBe(401)
    expect(removed.replayed).toBe(false)
    expect(messages(FAMILY_A)).toBe(1)

    d1.run('UPDATE "User" SET family_id = ? WHERE id = ?', FAMILY_A, PARENT_A)
    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ messages: false }), FAMILY_A)
    const disabled = await send(actorA, body({ content: 'once' }), requestKey)
    expect(disabled.status).toBe(403)
    expect(disabled.replayed).toBe(false)
    expect(messages(FAMILY_A)).toBe(1)
  })

  it('rejects foreign pickup and feature-off sends without writing', async () => {
    expect((await send(actorA, body({ pickup_id: PICKUP_B }), null)).status).toBe(404)
    expect((await send(actorB, body(), null)).status).toBe(403)
    expect(messages(FAMILY_A)).toBe(0)
    expect(messages(FAMILY_B)).toBe(0)
  })

  it('claims only same-family attachments and keeps messages household-scoped', async () => {
    const attachment = await upload(FAMILY_A, PARENT_A, new Uint8Array([1, 2, 3, 4]))
    expect((await send(actorB, body({ attachment_ids: [attachment.id] }), null)).status).toBe(403)

    d1.run('UPDATE "Family" SET features = ? WHERE id = ?', JSON.stringify({ messages: true }), FAMILY_B)
    expect((await send(actorB, body({ attachment_ids: [attachment.id] }), null)).status).toBe(404)

    const committed = await send(actorA, body({ attachment_ids: [attachment.id], pickup_id: PICKUP_A }), null)
    expect(committed.status).toBe(200)
    const message = (committed.body as { message: { id: string; attachments: string[] } }).message
    expect(message.attachments).toEqual([`/api/messages/attachments/${attachment.id}`])
    expect(d1.get('SELECT family_id, message_id FROM "MessageAttachment" WHERE id = ?', attachment.id)).toEqual({
      family_id: FAMILY_A,
      message_id: message.id,
    })
    expect(messages(FAMILY_B)).toBe(0)
    expect(messages(FAMILY_A)).toBe(1)
  })

  it('keeps identical uploads owned and allocates fresh rows after a claim', async () => {
    const bytes = new Uint8Array([9, 8, 7, 6])
    const parentDraft = await upload(FAMILY_A, PARENT_A, bytes)
    const sameUploaderDraft = await upload(FAMILY_A, PARENT_A, bytes)
    expect(sameUploaderDraft.id).toBe(parentDraft.id)

    const childDraft = await upload(FAMILY_A, CHILD_A, bytes)
    expect(childDraft.id).not.toBe(parentDraft.id)
    expect(childDraft.filename).not.toBe(parentDraft.filename)

    expect((await send(actorChildA, body({ content: 'Child cannot claim parent draft', attachment_ids: [parentDraft.id] }), null)).status).toBe(404)
    expect((await send(actorA, body({ content: 'Parent sends the photo', attachment_ids: [parentDraft.id] }), null)).status).toBe(200)

    const parentReuploadAfterClaim = await upload(FAMILY_A, PARENT_A, bytes)
    expect(parentReuploadAfterClaim.id).not.toBe(parentDraft.id)
    expect(parentReuploadAfterClaim.filename).not.toBe(parentDraft.filename)

    expect((await send(actorChildA, body({ content: 'Child sends the photo', attachment_ids: [childDraft.id] }), null)).status).toBe(200)
    expect(d1.get('SELECT family_id, uploaded_by, message_id FROM "MessageAttachment" WHERE id = ?', parentReuploadAfterClaim.id)).toEqual({
      family_id: FAMILY_A,
      uploaded_by: PARENT_A,
      message_id: null,
    })
    expect(messages(FAMILY_A)).toBe(2)
  })
})
