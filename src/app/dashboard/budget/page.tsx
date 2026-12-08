import { financeArchiveReviewEnabled } from '@/lib/finance-archive-read'
import { HouseholdPageState } from '@/components/layout/DashboardRecoveryCopy'
import { getServerActor } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import BudgetDashboard from '@/components/budget/BudgetDashboard'
import { FeatureOffState } from '@/components/ui/feature-gate'
import { readD1BudgetStats } from '@/lib/cloudflare/budget'

export const dynamic = 'force-dynamic'

interface CategoryBreakdown {
  category_id: string | null
  name: string
  icon: string
  color: string
  budget_limit: number | null
  total: number
  percentage: number
}

interface RecentTransaction {
  id: string
  amount: number
  type: string
  description: string | null
  date: string
  is_recurring: boolean
  recurring_interval: string | null
  category: {
    id: string
    name: string
    icon: string
    color: string
  } | null
  user: {
    id: string
    name: string
    avatar_url: string | null
  }
}

interface MonthlyTrend {
  month: string
  income: number
  expenses: number
  balance: number
}

export interface BudgetPageData {
  month: string
  total_income: number
  total_expenses: number
  balance: number
  /** Sum of the household's expense-category limits; null when none is set. */
  budget_limit: number | null
  category_breakdown: CategoryBreakdown[]
  recent_transactions: RecentTransaction[]
  monthly_trend: MonthlyTrend[]
}

export default async function BudgetPage() {
  const sessionUser = await getServerActor()

  if (!sessionUser) {
    redirect('/login')
  }

  // Finance reads own their person/parent gate, independent of layout routing.
  if (sessionUser.role !== 'parent') redirect('/dashboard')

  if (!sessionUser.family_id) return <HouseholdPageState page="budget" />

  // The native runtime is authoritative when D1 is selected. Keep this
  // branch ahead of every Prisma read so a Cloudflare request cannot fall
  // through to an unavailable Postgres client.
  const now = new Date()
  const targetYear = now.getUTCFullYear()
  const targetMonth = now.getUTCMonth() + 1
  const result = await readD1BudgetStats(
    {
      userId: sessionUser.id,
      familyId: sessionUser.family_id,
      role: sessionUser.role,
      generation: sessionUser.tokenVersion,
    },
    targetYear,
    targetMonth,
  )
  if (result.status === 401) redirect('/login')
  if (result.status === 403) return <FeatureOffState featureKey="budget" canManage />
  if (result.status !== 200) redirect('/dashboard')

  const body = result.body as any
  const data: BudgetPageData = {
    month: body.month,
    total_income: Number(body.total_income ?? 0),
    total_expenses: Number(body.total_expenses ?? 0),
    balance: Number(body.balance ?? 0),
    budget_limit: body.budget_limit == null ? null : Number(body.budget_limit),
    category_breakdown: (body.category_breakdown ?? []) as CategoryBreakdown[],
    recent_transactions: (body.recent_transactions ?? []).map((transaction: any) => ({
      ...transaction,
      date: new Date(transaction.date).toISOString(),
    })),
    monthly_trend: (body.monthly_trend ?? []).map((month: any) => ({
      ...month,
      balance: Math.round((Number(month.income ?? 0) - Number(month.expenses ?? 0)) * 100) / 100,
    })),
  }
  return <BudgetDashboard initialData={data} userId={sessionUser.id} canEdit archiveReviewEnabled={financeArchiveReviewEnabled()} />
  // Server-side gate (route inventory F-2): with Budget off, no transaction or
  // category is read, rendered or serialised. The APIs are gated the same way.
  // Current UTC calendar month, the same window `/api/budget/stats` uses
  // (server UTC, O-31). Transaction dates are date-only values at UTC midnight.
  // 1. Aggregate income and expenses for the month
  // 2. Category breakdown for expenses
  // Household limit: sum of every expense category's budget_limit (null when
  // none is set, and the dashboard then shows only what was spent).
  // 3. Recent transactions (same count as `/api/budget/stats`)
  // 4. Monthly trend (last 6 months)
  // Async aggregates must not serialize into a retired parent/household session.
  // This renews the original actor; it never adopts a newer account generation
  // or switches the household whose rows were read. Runtime race acceptance is
  // still required; this is a final authority check, not a lock-based snapshot.
}
