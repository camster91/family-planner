export const CALENDAR_FEED_PAGE_SIZE = 200;
export const CALENDAR_FEED_MAX_EVENTS = 10000;
export const CALENDAR_FEED_MAX_BYTES = 16 * 1024 * 1024;
export class CalendarFeedTooLarge extends Error {
  constructor() { super("Calendar feed exceeds complete export limits"); }
}
