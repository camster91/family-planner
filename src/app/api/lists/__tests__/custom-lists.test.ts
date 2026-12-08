// Custom lists stay plain checklists, and list names are validated. Pure
// schema/display checks: no route or database is involved (the list create
// route's household behaviour is covered by create-idempotency.d1.test.ts).
import { createListSchema } from '@/lib/validations'
import { isGroceryListType } from '@/lib/grocery-display'

it('keeps custom as a plain checklist and validates names', () => {
  expect(isGroceryListType('custom')).toBe(false)
  expect(createListSchema.safeParse({ name: ' ', type: 'custom' }).success).toBe(false)
  expect(createListSchema.safeParse({ name: 'Trip', type: 'unrecognized' }).success).toBe(false)
})
