'use client'

// Types, formatting helpers and small shared pieces of the inventory page.
import { AlertTriangle, Clock } from 'lucide-react'
import { type InventoryChangeIntent } from '@/lib/inventory-change-client'
import type { InventoryChangeOperation } from '@/lib/inventory-change-contract'
import { cn } from '@/lib/utils'
import { formatDateOnly } from '@/lib/dates'
import {
  asCategory,
  asDateKind,
  expiryLabel,
  type CookSuggestion,
  type DateKind,
  type ExpiryStatus,
  type InventoryItemDto,
  type UseSoonItem,
} from '@/lib/inventory'
import type { AdjustmentDto } from '@/lib/inventory-adjust'
import { inventoryFeedback as feedback, expiryFeedback, type InventoryFeedback } from '@/i18n/inventory'
import { InventoryText, useInventoryCopy } from '../inventory-copy'

export type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: T }

export interface CookData {
  suggestions: CookSuggestion[]
  recipesConsidered: number
  truncated: boolean
  /** Some recipes or items were past the server's scan caps (older servers omit it). */
  inputsTruncated?: boolean
  matching?: 'presence_only'
  comparisonIncomplete?: boolean
}

export interface HistoryEntry extends AdjustmentDto {
  item_name: string
  item_status: string
  /** Undo would work now (latest change to the item, unchanged since). Older servers omit it. */
  undoable?: boolean
}

export interface PageData {
  items: InventoryItemDto[]
  useSoon: UseSoonItem[]
  cook: Load<CookData>
  history: HistoryEntry[]
  capped: boolean
  historyFailed?: boolean
}

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

// Dates and times on this page are display only, in the viewer's locale
// (useDisplayLocale): "Use by Oct 5" / "Use by 5 Oct", "10:42 AM" / "10:42".
// Stored day keys and form values stay YYYY-MM-DD.
export function formatClock(date: Date, locale: string): string {
  return date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
}

export function formatAmount(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15)))
}

export function amountText(item: Pick<InventoryItemDto, 'amount' | 'unit'>): string | null {
  if (item.amount === null && !item.unit) return null
  if (item.amount === null) return item.unit
  const n = formatAmount(item.amount)
  return item.unit ? `${n} ${item.unit}` : n
}

export const STATUS_STYLE: Record<ExpiryStatus, string> = {
  past_use_by: 'bg-[var(--danger-tint)] text-[var(--danger-text)]',
  expired: 'bg-[var(--warning-tint)] text-[var(--warning-text)]',
  today: 'bg-[var(--warning-tint)] text-[var(--warning-text)]',
  soon: 'bg-[var(--warning-tint)] text-[var(--warning-text)]',
  later: 'bg-[var(--surface-fill)] text-label-secondary',
  none: 'bg-[var(--surface-fill)] text-label-secondary',
}

/** The date badge: the words carry the meaning; colour only reinforces them. */
export function ExpiryBadge({ status, daysLeft, dateKind }: { status: ExpiryStatus; daysLeft: number | null; dateKind: DateKind }) {
  const Icon = status === 'past_use_by' || status === 'expired' ? AlertTriangle : Clock
  return (
    <span
      data-testid="expiry-label"
      data-status={status}
      className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-footnote font-semibold', STATUS_STYLE[status])}
    >
      {status !== 'none' && status !== 'later' && <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
      <InventoryText feedback={expiryFeedback(expiryLabel(status, daysLeft, dateKind))} />
    </span>
  )
}

export type AdjustKind = 'consume' | 'discard'
export interface AdjustTarget {
  id: string
  name: string
  unit?: string | null
  version?: string
}

export type PendingStockChange = {
  intent: InventoryChangeIntent
  operation: InventoryChangeOperation
  name: string
  unit?: string | null
  uncertain: boolean
}

export function itemMeta(item: InventoryItemDto, locale: string, copy: ReturnType<typeof useInventoryCopy>): string {
  const parts: string[] = []
  const amount = amountText(item)
  if (amount) parts.push(amount)
  if (item.expires_on) parts.push(`${copy(asDateKind(item.date_kind))} ${formatDateOnly(item.expires_on, undefined, locale)}`)
  const category = asCategory(item.category)
  if (category) parts.push(copy(category))
  if (item.opened_on) parts.push(copy('openedDate', { date: formatDateOnly(item.opened_on, undefined, locale) }))
  return parts.join(' · ') || copy('noAmountDate')
}

export function historyText(e: HistoryEntry): InventoryFeedback {
  if (e.kind === 'discard') return feedback('threwName', { name: e.item_name })
  if (e.status_after === 'active' && e.amount_delta !== null) {
    return feedback('usedAmount', { amount: formatAmount(-e.amount_delta), name: e.item_name })
  }
  return feedback('usedName', { name: e.item_name })
}

export function historyCopy(e: HistoryEntry, copy: ReturnType<typeof useInventoryCopy>): string {
  const value = historyText(e)
  return 'raw' in value ? value.raw : copy(value.key, value.params)
}

export function StockEditSummary({ operation }: { operation: InventoryChangeOperation }) {
  const copy = useInventoryCopy()
  if (operation.kind !== 'edit') return null
  const changes = operation.changes
  const blank = copy('stockChangeNotRecorded')
  const fields: Array<[string, string]> = []
  if (changes.name !== undefined) fields.push([copy('name'), changes.name])
  if (changes.location !== undefined) fields.push([copy('where'), copy(changes.location)])
  if (changes.amount !== undefined) fields.push([copy('amount'), changes.amount === null ? blank : formatAmount(changes.amount)])
  if (changes.unit !== undefined) fields.push([copy('unit'), changes.unit || blank])
  if (changes.expires_on !== undefined) fields.push([copy('packDate'), changes.expires_on || blank])
  if (changes.date_kind !== undefined) fields.push([copy('foodPhotoDateKind'), copy(changes.date_kind)])
  if (changes.category !== undefined) fields.push([copy('category'), changes.category ? copy(changes.category) : blank])
  if (changes.purchased_on !== undefined) fields.push([copy('bought'), changes.purchased_on || blank])
  if (changes.opened_on !== undefined) fields.push([copy('opened'), changes.opened_on || blank])
  return <details className="rounded-xl bg-[var(--surface-fill)] p-3"><summary className="min-h-[44px] cursor-pointer py-2">{copy('stockChangeReviewedDetails')}</summary><dl className="space-y-2">{fields.map(([label, value]) => <div key={label} className="grid grid-cols-2 gap-3 text-footnote"><dt>{label}</dt><dd className="break-words">{value}</dd></div>)}</dl></details>
}
