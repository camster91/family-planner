// Morning summary cron route on D1 (O-40; ported from the PostgreSQL
// morning-summary.integration.test.ts): the columns default to off for a row
// written without them, the once-a-day claim is a guarded conditional UPDATE
// (concurrent calls send once), households stay apart, and the in-app row and
// email go through the one delivery helper. Only mail transport is mocked.
jest.mock('@/lib/mail', () => ({
  ...jest.requireActual('@/lib/mail'),
  sendMail: jest.fn(async () => undefined),
  isMailConfigured: () => true,
}))

import { json, routeRequest, useD1 } from '@/__tests__/helpers/d1-harness'
import { sendMail } from '@/lib/mail'
import { POST } from '../route'

const FAM = 'msd1-family'
const FAM2 = 'msd1-family-2'
const PARENT = 'msd1-parent'
const KID = 'msd1-kid'
const OTHER = 'msd1-other'
const SECRET = 'msd1-cron-secret-value'
const TZ = 'America/Toronto'
const USERS = [PARENT, KID, OTHER]
const IN = `(${USERS.map(() => '?').join(',')})`

describe('morning summary cron on D1', () => {
  const d1 = useD1()
  const saved = process.env.CRON_SECRET
  // Today in Toronto, whatever the clock says, so the test runs any day.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const todayDate = new Date(`${today}T00:00:00Z`)
  const post = (secret: string | null = SECRET) =>
    POST(routeRequest('/api/cron/morning-summary', { method: 'POST', headers: secret ? { 'x-cron-secret': secret } : {} }))

  beforeAll(() => { process.env.CRON_SECRET = SECRET })
  afterAll(() => {
    if (saved === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = saved
  })

  beforeEach(() => {
    ;(sendMail as jest.Mock).mockClear()
    d1.insert('Family', [
      { id: FAM, name: 'Summary home', invite_code: 'msd1-invite' },
      { id: FAM2, name: 'Summary other', invite_code: 'msd1-invite-2' },
    ])
    // Written the way a row from before O-40 looks: the INSERT names none of
    // the morning_summary_* columns, so only the column DEFAULT can fill them.
    d1.run(
      `INSERT INTO "User" (id, email, name, role, family_id, email_verified) VALUES
        (?, 'p@msd1.test', 'Pat Parent', 'parent', ?, 1),
        (?, 'k@msd1.test', 'Kim Kid', 'child', ?, 1),
        (?, 'o@msd1.test', 'Oli Other', 'parent', ?, 0)`,
      PARENT, FAM, KID, FAM, OTHER, FAM2,
    )
    d1.insert('Chore', [
      { id: 'msd1-c1', family_id: FAM, title: 'Feed the cat', assigned_to: KID, due_date: todayDate, created_by: PARENT },
      { id: 'msd1-c2', family_id: FAM, title: 'Done one', assigned_to: KID, due_date: todayDate, status: 'completed', created_by: PARENT },
      { id: 'msd1-c3', family_id: FAM2, title: 'FOREIGN chore', assigned_to: OTHER, due_date: todayDate, created_by: OTHER },
    ])
  })

  it('an old row, written without the columns, is opted out; nothing is sent', async () => {
    const rows = d1.all(`SELECT morning_summary_enabled, morning_summary_time_zone, morning_summary_sent_on FROM "User" WHERE id IN ${IN}`, ...USERS)
    expect(rows).toHaveLength(3)
    for (const r of rows) expect(r).toEqual({ morning_summary_enabled: 0, morning_summary_time_zone: null, morning_summary_sent_on: null })
    const res = await json(await post())
    expect(res.status).toBe(200)
    expect(res.body.sent).toEqual({ inApp: 0, email: 0 })
    expect(d1.count('Notification', `user_id IN ${IN}`, ...USERS)).toBe(0)
  })

  it('fails closed without the secret', async () => {
    expect((await post(null)).status).toBe(401)
    expect((await post('wrong-secret')).status).toBe(401)
  })

  it('refuses an unknown fallback zone', async () => {
    const res = await POST(routeRequest('/api/cron/morning-summary', { method: 'POST', headers: { 'x-cron-secret': SECRET }, query: { tz: 'Mars/Olympus' } }))
    expect(res.status).toBe(400)
  })

  it('sends once per person per local day, even to concurrent calls', async () => {
    d1.run(`UPDATE "User" SET morning_summary_enabled = 1, morning_summary_time_zone = ? WHERE id IN ${IN}`, TZ, ...USERS)
    const bodies = await Promise.all([post(), post(), post()].map(async (r) => (await json(await r)).body))
    expect(bodies.reduce((n, b) => n + b.sent.inApp, 0)).toBe(3)

    const notes = d1.all<{ user_id: string; message: string }>(`SELECT user_id, message FROM "Notification" WHERE type = 'summary' AND user_id IN ${IN}`, ...USERS)
    expect(notes).toHaveLength(3)
    const byUser = Object.fromEntries(notes.map((n) => [n.user_id, n.message]))
    expect(byUser[KID]).toBe('Today: 1 chore (Feed the cat).')
    expect(byUser[PARENT]).toBe('Today: 1 chore to check.')
    expect(byUser[OTHER]).toBe('Today: 1 chore (FOREIGN chore).')
    expect(byUser[KID]).not.toContain('FOREIGN')

    // Verified addresses get email; the unverified one gets in-app only.
    expect((sendMail as jest.Mock).mock.calls.map((c) => c[0].to).sort()).toEqual(['k@msd1.test', 'p@msd1.test'])
    for (const c of d1.all<{ morning_summary_sent_on: string }>(`SELECT morning_summary_sent_on FROM "User" WHERE id IN ${IN}`, ...USERS)) {
      expect(c.morning_summary_sent_on).toBe(today)
    }

    // A later retry the same day sends nothing.
    const again = (await json(await post())).body
    expect(again.sent).toEqual({ inApp: 0, email: 0 })
    expect(again.skipped.alreadySent).toBe(3)
  })
})
