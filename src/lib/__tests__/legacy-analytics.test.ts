import {
  isLegacyAnalyticsType,
  legacyAnalyticsTypeFilter,
  LEGACY_ANALYTICS_RETENTION_DAYS,
  LEGACY_ANALYTICS_RETENTION_MS,
} from '../legacy-analytics'

describe('legacy analytics', () => {
  it('matches legacy page-view/click types and never real household activity', () => {
    expect(isLegacyAnalyticsType('event_page_view')).toBe(true)
    expect(isLegacyAnalyticsType('event_cta_click')).toBe(true)
    expect(isLegacyAnalyticsType('event_created')).toBe(false)
    expect(isLegacyAnalyticsType('events_imported')).toBe(false)
    expect(isLegacyAnalyticsType('chore_completed')).toBe(false)
    expect(isLegacyAnalyticsType(undefined)).toBe(false)
    // `_` is a LIKE wildcard: escaped so `events_imported` never matches.
    expect(legacyAnalyticsTypeFilter()).toEqual({ startsWith: 'event\\_', notIn: ['event_created'] })
  })

  it('keeps 90 days', () => {
    expect(LEGACY_ANALYTICS_RETENTION_DAYS).toBe(90)
    expect(LEGACY_ANALYTICS_RETENTION_MS).toBe(90 * 86_400_000)
  })
})
