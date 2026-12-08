jest.mock('next/server', () => require('@/__tests__/helpers/two-household').nextServerMock)
jest.mock('next/headers', () => require('@/__tests__/helpers/two-household').nextHeadersMock)
jest.mock('@/lib/session', () => require('@/__tests__/helpers/two-household').sessionMock)
jest.mock('@/lib/feature-gate-server', () => ({ featureGate: jest.fn(async () => null) }))

jest.mock('@/lib/household-lock', () => {
  const actual = jest.requireActual('@/lib/household-lock')
  return { ...actual, lockUser: jest.fn(actual.lockUser), lockHousehold: jest.fn(actual.lockHousehold) }
})

import { lockUser, lockHousehold } from '@/lib/household-lock'
import { POST } from '../create/route'
import { db, req, writesTo } from '@/__tests__/helpers/two-household'
import { createListSchema } from '@/lib/validations'
import { isGroceryListType } from '@/lib/grocery-display'

beforeEach(() => { db.reset(); jest.clearAllMocks() })
it('keeps custom as a plain checklist and validates names', () => {
  expect(isGroceryListType('custom')).toBe(false)
  expect(createListSchema.safeParse({ name: ' ', type: 'custom' }).success).toBe(false)
  expect(createListSchema.safeParse({ name: 'Trip', type: 'unrecognized' }).success).toBe(false)
})

const cover = '/api/files/chores/abcdef0123456789.jpg'
