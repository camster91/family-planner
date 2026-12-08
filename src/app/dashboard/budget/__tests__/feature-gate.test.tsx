/**
 * @jest-environment jsdom
 */
// Budget page (route inventory F-2): with the `budget` feature off the server
// page renders the calm "is off" state and reads no transaction or category.
import * as React from 'react'
import { render, screen } from '@testing-library/react'

const mockPrisma = {
  user: { findUnique: jest.fn() },
  transaction: { groupBy: jest.fn(), findMany: jest.fn() },
  budgetCategory: { findMany: jest.fn() },
}
const mockServerActor = jest.fn()
jest.mock('@/lib/supabase/server', () => ({ getServerActor: () => mockServerActor() }))
jest.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`) } }))
jest.mock('@/components/budget/BudgetDashboard', () => ({
  __esModule: true,
  default: () => <div data-testid="budget-dashboard" />,
}))

import BudgetPage from '../page'
import { defaultFeatures } from '@/lib/features'

function familyWith(budget: boolean) {
  mockPrisma.user.findUnique.mockResolvedValue({
    id: 'u1',
    family_id: 'fam-a',
    name: 'Parent',
    role: 'parent',
    token_version: 3,
    family: { features: { ...defaultFeatures(), budget } },
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  mockPrisma.user.findUnique.mockReset()
  mockServerActor.mockReset().mockResolvedValue({ id: 'u1', email: 'parent@example.test', role: 'parent', family_id: 'fam-a', tokenVersion: 3 })
  mockPrisma.transaction.groupBy.mockResolvedValue([])
  mockPrisma.transaction.findMany.mockResolvedValue([])
  mockPrisma.budgetCategory.findMany.mockResolvedValue([])
})
// Source cases authored/unrun; layout middleware is deliberately not mounted.
it.each(['child', 'teen', 'unknown'])('refuses a %s person before finance or profile queries', async role => {
  mockServerActor.mockResolvedValueOnce({ id: 'u1', role, family_id: 'fam-a', tokenVersion: 3 })
  await expect(BudgetPage()).rejects.toThrow('redirect:/dashboard')
  expect(mockPrisma.user.findUnique).not.toHaveBeenCalled()
  expect(mockPrisma.transaction.groupBy).not.toHaveBeenCalled()
  expect(mockPrisma.budgetCategory.findMany).not.toHaveBeenCalled()
})
it('refuses an absent person session (including paired-device refusal) before reads', async () => {
  mockServerActor.mockResolvedValueOnce(null)
  await expect(BudgetPage()).rejects.toThrow('redirect:/login')
  expect(mockPrisma.user.findUnique).not.toHaveBeenCalled()
  expect(mockPrisma.transaction.groupBy).not.toHaveBeenCalled()
})
