import { eventPersonKey } from './event-participants'
import type { PersonOption } from './person-display'
import { logRouteWarning } from './api-error'

export async function readHouseholdPeopleOptions(familyId: string, screen: string): Promise<PersonOption[]> {
  try {
    const people =
      await (async () => {
                    const [{ getD1Database }, { readD1HouseholdPeople }] = await Promise.all([
                      import('./cloudflare/database'),
                      import('./cloudflare/event-participants'),
                    ])
                    return readD1HouseholdPeople((await getD1Database()).withSession('first-primary'), familyId)
                  })()
    return [...people.values()].map((person) => ({
      key: eventPersonKey(person),
      name: person.name,
      color: person.color,
    }))
  } catch (error) {
    logRouteWarning(`${screen} household people`, error, undefined)
    return []
  }
}
