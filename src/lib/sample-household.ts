/**
 * The sample household that Claude's and ChatGPT's reviewers sign in to. The
 * owner makes it on their page; its password is shown once and is stored only
 * as a hash. Everything in it is made up, and it is an ordinary household, so
 * the usual household isolation keeps it away from every real family.
 *
 * It ends after 90 days: `ensurePlatformSettings()` closes the account and
 * `readSampleHousehold()` deletes what is left.
 */
import { randomBytes, randomInt } from 'node:crypto'
import { hashPassword } from '@/lib/auth'
import type { D1Store } from '@/lib/cloudflare/database'
import { createD1Family } from '@/lib/cloudflare/family-create'
import { deleteD1Household } from '@/lib/cloudflare/account-deletion'
import { deletePrivateObject } from '@/lib/cloudflare/storage'
import { createFamilyInviteCode } from '@/lib/family-invite'
import { defaultFeatures } from '@/lib/features'
import { DEFAULT_GROCERY_LIST_NAME } from '@/lib/grocery-from-recipe-contract'
import { readPlatformSettings, writePlatformSettings } from '@/lib/platform-settings'
import { SAMPLE_EMAIL, SAMPLE_EMAIL_DOMAIN, SAMPLE_FAMILY_ID, SAMPLE_USER_ID } from '@/lib/sample-account'

const DAY_MS = 24 * 60 * 60 * 1000
export const SAMPLE_DAYS = 90
const GROCERY_LIST_ID = 'sample-groceries'
const MIA = 'sample-mia'
const LEO = 'sample-leo'

export interface SampleHousehold {
  email: string
  expiresAt: string
}

export async function readSampleHousehold(db: D1Store): Promise<SampleHousehold | null> {
  const { SAMPLE_HOUSEHOLD_EXPIRES_AT: expiresAt } = await readPlatformSettings(db)
  if (!expiresAt) return null
  if (Date.parse(expiresAt) > Date.now()) return { email: SAMPLE_EMAIL, expiresAt }
  await removeSampleHousehold(db)
  return null
}

/** Deletes the sample household, if there is one. */
export async function removeSampleHousehold(db: D1Store): Promise<void> {
  const user = await db.withSession('first-primary').prepare('SELECT family_id FROM "User" WHERE id = ?1').bind(SAMPLE_USER_ID).first<{ family_id: string | null }>()
  // The same deletion a parent uses: every member, row, upload, session and AI connection of the household.
  if (user?.family_id === SAMPLE_FAMILY_ID) await deleteD1Household(SAMPLE_FAMILY_ID, SAMPLE_USER_ID, { database: db, removeObject: deletePrivateObject })
  else if (user) await db.prepare('DELETE FROM "User" WHERE id = ?1').bind(SAMPLE_USER_ID).run()
  await writePlatformSettings(db, {}, ['SAMPLE_HOUSEHOLD_EXPIRES_AT'])
}

/** Makes the sample household, or replaces it with a fresh one and a new password. */
export async function createSampleHousehold(db: D1Store, origin: string, now = Date.now()): Promise<SampleHousehold & { password: string }> {
  await removeSampleHousehold(db)
  const password = randomBytes(15).toString('base64url')
  // Same user id every time, so a new session number keeps an earlier reviewer's cookie out.
  const tokenVersion = randomInt(1, 2 ** 31)
  const expiresAt = new Date(now + SAMPLE_DAYS * DAY_MS).toISOString()
  await db
    .prepare(`INSERT INTO "User" (id, email, password, name, role, email_verified, created_at, token_version) VALUES (?1, ?2, ?3, 'Sam Rivera', 'parent', 1, ?4, ?5)`)
    .bind(SAMPLE_USER_ID, SAMPLE_EMAIL, await hashPassword(password), now, tokenVersion)
    .run()
  try {
    const family = await createD1Family(db, {
      userId: SAMPLE_USER_ID,
      tokenVersion,
      familyId: SAMPLE_FAMILY_ID,
      name: 'The Rivera Family (sample)',
      inviteCode: createFamilyInviteCode(),
      features: JSON.stringify({ ...defaultFeatures(), notes: true }),
      now,
      groceryListId: GROCERY_LIST_ID,
      groceryListName: DEFAULT_GROCERY_LIST_NAME,
    })
    if (typeof family === 'string') throw new Error('Sample household was not created')
    // The children have no password, so nobody can sign in as them.
    await db.batch(
      [
        { id: MIA, name: 'Mia', role: 'teen', age: 14 },
        { id: LEO, name: 'Leo', role: 'child', age: 9 },
      ].map((child) =>
        db
          .prepare(`INSERT INTO "User" (id, email, name, role, age, family_id, email_verified, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)`)
          .bind(child.id, `${child.name.toLowerCase()}@${SAMPLE_EMAIL_DOMAIN}`, child.name, child.role, child.age, SAMPLE_FAMILY_ID, now),
      ),
    )
    await fillSampleHousehold(origin, now, tokenVersion)
    await writePlatformSettings(db, { SAMPLE_HOUSEHOLD_EXPIRES_AT: expiresAt })
  } catch (error) {
    await removeSampleHousehold(db)
    throw error
  }
  return { email: SAMPLE_EMAIL, expiresAt, password }
}

/** Adds the made-up chores, events, list items, meals and notes through the app's own routes, as the sample parent. */
async function fillSampleHousehold(origin: string, now: number, tokenVersion: number): Promise<void> {
  const { callApi } = await import('@/lib/mcp/dispatch')
  const actor = { connectionId: 'sample', userId: SAMPLE_USER_ID, email: SAMPLE_EMAIL, familyId: SAMPLE_FAMILY_ID, tokenVersion, scope: 'full' as const }
  const post = async (path: string, body: Record<string, unknown>) => {
    const result = await callApi(actor, { method: 'POST', path, body }, origin)
    if (!result.ok) throw new Error(`Sample household: ${path} answered ${result.status}`)
    return result.body as Record<string, unknown>
  }
  const day = (days: number) => new Date(now + days * DAY_MS).toISOString().slice(0, 10)
  const at = (days: number, time: string) => `${day(days)}T${time}:00.000Z`

  for (const [title, assigned_to, due, points, frequency] of [
    ['Feed the cat', LEO, 0, 5, 'daily'],
    ['Empty the dishwasher', MIA, 0, 10, 'once'],
    ['Take out the recycling', MIA, 1, 10, 'weekly'],
    ['Tidy the playroom', LEO, 2, 10, 'once'],
    ['Water the plants', SAMPLE_USER_ID, 3, 5, 'once'],
  ] as const) {
    await post('/api/chores/create', { title, assigned_to, due_date: day(due), points, frequency })
  }
  for (const [title, days, start, end, event_type, location] of [
    ['Soccer practice', 1, '21:00', '22:30', 'sports', 'Riverside Field'],
    ['Science fair', 3, '15:00', '17:00', 'school', 'Maple Street School'],
    ['Dinner at Grandma’s', 4, '22:00', '23:30', 'family', null],
    ['Piano lesson', 6, '20:00', '20:45', 'other', 'Harmony Music'],
  ] as const) {
    await post('/api/events', { title, start_time: at(days, start), end_time: at(days, end), event_type, location })
  }
  for (const [content, quantity] of [['Milk', 2], ['Apples', 6], ['Whole wheat bread', 1], ['Pasta', 2], ['Tomatoes', 4]] as const) {
    await post('/api/lists/items/create', { listId: GROCERY_LIST_ID, content, quantity })
  }
  for (const [days, recipe_name] of [[0, 'Spaghetti with tomato sauce'], [1, 'Chicken tacos'], [2, 'Vegetable stir fry'], [3, 'Homemade pizza']] as const) {
    await post('/api/meals', { date: day(days), meal_type: 'dinner', recipe_name })
  }
  await post('/api/notes', { title: 'Library books', body: 'Due back on Friday. They are in the blue bag by the door.' })
}
