'use client'

// Location shortcuts, the "Past use-by" and "Use soon" lists, and the filter bar.
import * as React from 'react'
import { Search, Trash2, Utensils, type LucideIcon } from 'lucide-react'
import { useDisplayLocale } from '@/components/ui/use-display-locale'
import { cn } from '@/lib/utils'
import { formatDateOnly } from '@/lib/dates'
import {
  INVENTORY_CATEGORIES,
  INVENTORY_LOCATIONS,
  asDateKind,
  type InventoryCategory,
  type InventoryItemDto,
  type InventoryLocation,
  type UseSoonItem,
} from '@/lib/inventory'
import { useInventoryCopy } from '../inventory-copy'
import { type AdjustKind, type AdjustTarget, ExpiryBadge } from './shared'

/** Shortcuts share the existing location filter; counts describe loaded stock,
 * not a new persisted view or an estimate of unreturned inventory. */
export function InventoryLocations({ items, where, onWhere, capped }: {
  items: InventoryItemDto[]
  where: InventoryLocation | 'all'
  onWhere: (location: InventoryLocation | 'all') => void
  capped: boolean
}) {
  const copy = useInventoryCopy()
  const locale = useDisplayLocale()
  const counts = { all: items.length, fridge: 0, freezer: 0, pantry: 0 }
  for (const item of items) counts[item.location] += 1
  const locations = ['all', ...INVENTORY_LOCATIONS] as const
  const countLabel = (count: number) => {
    const key = capped
      ? count === 0 ? 'locationCountIncomplete' : count === 1 ? 'locationCountCappedOne' : 'locationCountCapped'
      : count === 1 ? 'locationCountOne' : 'locationCountMany'
    return copy(key, { count: count.toLocaleString(locale) })
  }
  return (
    <section aria-labelledby="inventory-locations" className="min-w-0" data-testid="inventory-shortcuts">
      <h2 id="inventory-locations" className="section-header">{copy('locations')}</h2>
      <div className="card-apple grid grid-cols-2 gap-2 p-3 md:grid-cols-1">
        {locations.map((location) => (
          <button
            key={location}
            type="button"
            aria-pressed={where === location}
            onClick={() => onWhere(location)}
            className={cn('flex min-h-[44px] w-full min-w-0 flex-col items-start justify-between gap-1 rounded-[var(--radius-md)] md:flex-row md:items-center md:gap-3 px-3 py-2 text-left text-subhead focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-text)]', where === location ? 'bg-accent-fill text-on-accent' : 'bg-[var(--surface-fill)] text-label-primary')}
          >
            <span className={cn('min-w-0 [overflow-wrap:anywhere]', where === location ? 'text-on-accent' : 'text-label-primary')}>{copy(location === 'all' ? 'everywhere' : location)}</span>
            <span className={cn('min-w-0 max-w-full text-footnote [overflow-wrap:anywhere] md:max-w-[60%] md:text-right', where === location ? 'text-on-accent' : 'text-label-primary')}>{countLabel(counts[location])}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

export function ActionButton({
  onClick,
  disabled,
  icon: Icon,
  children,
  label,
}: {
  onClick: () => void
  disabled?: boolean
  icon: LucideIcon
  children: React.ReactNode
  /** Accessible name when the visible text needs the item's name; it must contain the visible text (WCAG 2.5.3). */
  label: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="btn-ghost min-h-[44px] min-w-[44px] px-3 text-subhead disabled:opacity-50"
    >
      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </button>
  )
}

export function PastUseBySection({
  items,
  canWrite,
  busy,
  onDiscard,
}: {
  items: InventoryItemDto[]
  canWrite: boolean
  busy: string | null
  onDiscard: (target: AdjustTarget) => void
}) {
  const copy = useInventoryCopy()
  const locale = useDisplayLocale()
  return (
    <section aria-labelledby="inventory-past-use-by" data-testid="past-use-by">
      <h2 id="inventory-past-use-by" className="section-header">
        {copy('pastUseBy')}
      </h2>
      <div className="card-apple overflow-hidden">
        <p className="px-4 pt-3 text-footnote text-label-secondary">
          {copy('pastSafety')}
        </p>
        <ul className="divide-y divide-[var(--surface-separator)]">
          {items.map((item) => (
            <li
              key={item.id}
              data-testid="past-use-by-item"
              className="px-4 py-3 min-h-[52px] flex flex-wrap items-center gap-x-3 gap-y-2"
            >
              <span className="flex-1 min-w-[10rem]">
                <span className="block text-body text-label-primary break-words">{item.name}</span>
                <span className="block text-footnote text-label-secondary">
                  {copy(item.location)} · {copy('use_by')} {item.expires_on ? formatDateOnly(item.expires_on, undefined, locale) : ''}
                </span>
              </span>
              <ExpiryBadge status={item.expiry.status} daysLeft={item.expiry.daysLeft} dateKind={item.date_kind} />
              {canWrite && (
                <ActionButton
                  icon={Trash2}
                  disabled={busy === item.id}
                  label={copy('throwAwayName', { name: item.name })}
                  onClick={() => onDiscard({ id: item.id, name: item.name })}
                >
                  {copy('throwAway')}
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

export function UseSoonSection({
  acrossLocations = false,
  items,
  canWrite,
  busy,
  onAdjust,
}: {
  acrossLocations?: boolean
  items: UseSoonItem[]
  canWrite: boolean
  busy: string | null
  onAdjust: (target: AdjustTarget, kind: AdjustKind) => void
}) {
  const copy = useInventoryCopy()
  const locale = useDisplayLocale()
  return (
    <section aria-labelledby="inventory-use-soon" data-testid="use-soon">
      <h2 id="inventory-use-soon" className="section-header">
        {copy('useSoon')}
      </h2>
      {acrossLocations && <p className="mb-2 text-footnote text-label-secondary">{copy('useSoonAllLocations')}</p>}
      <div className="card-apple overflow-hidden">
        {items.length === 0 ? (
          <p className="p-4 text-subhead text-label-secondary">{copy('nothingSoon')}</p>
        ) : (
          <ul className="divide-y divide-[var(--surface-separator)]">
            {items.map((item) => (
              <li
                key={item.id}
                data-testid="use-soon-item"
                className="px-4 py-3 min-h-[52px] flex flex-wrap items-center gap-x-3 gap-y-2"
              >
                <span className="flex-1 min-w-[10rem]">
                  <span className="block text-body text-label-primary break-words">{item.name}</span>
                  <span className="block text-footnote text-label-secondary">
                    {copy(item.location)} · {copy(asDateKind(item.dateKind))}{' '}
                    {formatDateOnly(item.expiresOn, undefined, locale)}
                  </span>
                </span>
                <ExpiryBadge status={item.status} daysLeft={item.daysLeft} dateKind={asDateKind(item.dateKind)} />
                {canWrite && (
                  <span className="flex flex-wrap gap-2">
                    <ActionButton
                      icon={Utensils}
                      disabled={busy === item.id}
                      label={copy('usedItName', { name: item.name })}
                      onClick={() => onAdjust({ id: item.id, name: item.name }, 'consume')}
                    >
                      {copy('usedIt')}
                    </ActionButton>
                    <ActionButton
                      icon={Trash2}
                      disabled={busy === item.id}
                      label={copy('throwAwayName', { name: item.name })}
                      onClick={() => onAdjust({ id: item.id, name: item.name }, 'discard')}
                    >
                      {copy('throwAway')}
                    </ActionButton>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

export function FilterBar({
  query,
  onQuery,
  where,
  onWhere,
  category,
  onCategory,
  shown,
  total,
  filtersOn,
  onClear,
}: {
  query: string
  onQuery: (v: string) => void
  where: InventoryLocation | 'all'
  onWhere: (v: InventoryLocation | 'all') => void
  category: InventoryCategory | 'all'
  onCategory: (v: InventoryCategory | 'all') => void
  shown: number
  total: number
  filtersOn: boolean
  onClear: () => void
}) {
  const copy = useInventoryCopy()
  const id = React.useId()
  return (
    <div role="search" aria-label={copy('searchInventory')} className="card-apple p-3 space-y-3" data-testid="inventory-filters">
      <div className="relative">
        <label htmlFor={`${id}-q`} className="sr-only">
          {copy('searchName')}
        </label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-label-tertiary" aria-hidden="true" />
        <input
          id={`${id}-q`}
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          maxLength={100}
          placeholder={copy('searchName')}
          className="w-full input-apple min-h-[44px] pl-9"
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-where`} className="text-footnote text-label-secondary mb-1 block">
            {copy('where')}
          </label>
          <select
            id={`${id}-where`}
            value={where}
            onChange={(e) => onWhere(e.target.value as InventoryLocation | 'all')}
            className="w-full input-apple min-h-[44px]"
          >
            <option value="all">{copy('everywhere')}</option>
            {INVENTORY_LOCATIONS.map((loc) => (
              <option key={loc} value={loc}>
                {copy(loc)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-category`} className="text-footnote text-label-secondary mb-1 block">
            {copy('category')}
          </label>
          <select
            id={`${id}-category`}
            value={category}
            onChange={(e) => onCategory(e.target.value as InventoryCategory | 'all')}
            className="w-full input-apple min-h-[44px]"
          >
            <option value="all">{copy('allCategories')}</option>
            {INVENTORY_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {copy(c)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {filtersOn && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-footnote text-label-secondary" data-testid="filter-count">
            {copy('filterCount', { shown, total })}
          </p>
          <button type="button" className="btn-plain min-h-[44px]" onClick={onClear}>
            {copy('clearSearch')}
          </button>
        </div>
      )}
    </div>
  )
}
