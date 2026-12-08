export interface GetStartedSteps {
  /** More than one member, or an invite still waiting to be accepted. */
  invited: boolean
  /** Any chore exists for the household. */
  hasChore: boolean
  /** Any calendar event exists for the household. */
  hasEvent: boolean
  /** A two-way calendar connection or a subscribed (ICS) calendar exists. */
  hasCalendar: boolean
}

export function allStepsDone(steps: GetStartedSteps): boolean {
  return steps.invited && steps.hasChore && steps.hasEvent && steps.hasCalendar
}

/**
 * Facts behind the honest empty states on the personal Today page (any
 * role, never fridge mode): has this household ever added a chore, and does
 * it have a grocery list at all. Only two yes/no flags leave the server.
 */
export interface TodayStarts {
  /** Any chore exists for the household (done, open or old). */
  hasChore: boolean
  /** A `grocery` or `shopping` list exists (both are grocery lists, ADR-0007). */
  hasGroceryList: boolean
}

export const GROCERY_LIST_TYPES = ['grocery', 'shopping'] as const
