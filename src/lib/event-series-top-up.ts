import { eventRepeatReady } from './event-series'

export async function topUpHouseholdEventSeries(familyId: string | null | undefined, now: Date = new Date(), wantedMs?: number): Promise<void> {
  if (!familyId || !eventRepeatReady()) return
  try {
    const [{ getD1Database }, { topUpD1EventSeries }] = await Promise.all([import('./cloudflare/database'), import('./cloudflare/event-series')])
    await topUpD1EventSeries((await getD1Database()).withSession('first-primary'), familyId, now, wantedMs)
  } catch (cause) {
    console.warn('[event-series] top-up could not finish', cause instanceof Error ? cause.name : 'unknown error')
  }
}
