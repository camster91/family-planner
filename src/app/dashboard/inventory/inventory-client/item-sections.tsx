'use client'

// "What can I cook", one location's items, and the recent history list.
import Link from 'next/link'
import { BookOpen, ChefHat, ChevronRight, History, Undo2 } from 'lucide-react'
import { Skeleton } from '@/components/ui/Skeleton'
import { useDisplayLocale } from '@/components/ui/use-display-locale'
import { AddToGroceriesButton } from '@/components/meals/AddToGroceriesButton'
import { asDateKind, type InventoryItemDto, type InventoryLocation } from '@/lib/inventory'
import { inventoryFeedback as feedback } from '@/i18n/inventory'
import { InventoryText, useInventoryCopy } from '../inventory-copy'
import { ActionButton } from './overview-sections'
import {
  type CookData,
  ExpiryBadge,
  historyCopy,
  type HistoryEntry,
  historyText,
  itemMeta,
  type Load,
} from './shared'

export function CookSection({ load, onRetry, canOpenRecipes }: { load: Load<CookData>; onRetry: () => void; canOpenRecipes: boolean }) {
  const copy = useInventoryCopy()
  return (
    <section aria-labelledby="inventory-cook" data-testid="what-can-i-cook">
      <h2 id="inventory-cook" className="section-header">
        {copy('cook')}
      </h2>
      {load.state === 'loading' ? (
        <div className="card-apple p-4 space-y-2" role="status" aria-label={copy('loadingRecipes')}>
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ) : load.state === 'error' ? (
        <div className="card-apple p-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-subhead text-[var(--danger-text)]">{copy('recipesFailed')}</p>
          <button type="button" className="btn-tinted min-h-[44px]" onClick={onRetry}>
            {copy('tryAgain')}
          </button>
        </div>
      ) : load.data.suggestions.length === 0 ? (
        <p className="card-apple p-4 text-subhead text-label-secondary" data-testid="cook-empty">
          {load.data.comparisonIncomplete ? copy('cookComparisonIncomplete') : load.data.inputsTruncated
            ? copy('recipesEmptyCapped')
            : copy('recipesEmpty')}
        </p>
      ) : (
        <>
          {load.data.inputsTruncated && (
            <p className="mb-3 text-footnote text-label-secondary" data-testid="cook-incomplete">
              {copy('recipesIncomplete')}
            </p>
          )}
          {load.data.comparisonIncomplete && <p className="mb-3 text-footnote" role="status">{copy('cookComparisonIncomplete')}</p>}
          <p className="mb-3 text-footnote text-label-secondary">{copy('cookPresenceOnly')}</p>
          <ul className="space-y-3">
            {load.data.suggestions.map((s) => (
              <li key={s.recipeId} data-testid="cook-suggestion" data-recipe-id={s.recipeId} className="card-apple p-4 space-y-2">
                <div className="flex items-start gap-3">
                  <span className="w-9 h-9 shrink-0 rounded-full bg-[var(--tint-meals)]/10 flex items-center justify-center">
                    <ChefHat className="w-4 h-4 text-[var(--tint-meals)]" aria-hidden="true" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <h3 className="text-body font-semibold text-label-primary break-words">{s.title}</h3>
                    <p className="text-footnote text-label-secondary" data-testid="cook-coverage">
                      {s.missingCount === 0
                        ? copy(s.totalCount === 1 ? 'haveAllOne' : 'haveAllMany', { count: s.totalCount })
                        : copy('haveSome', { have: s.haveCount, total: s.totalCount })}
                      {s.useSoonCount > 0 ? copy(s.useSoonCount === 1 ? 'cookSoonOne' : 'cookSoonMany', { count: s.useSoonCount }) : ''}
                    </p>
                  </div>
                </div>
                <p className="text-subhead text-label-primary break-words">
                  <span className="font-semibold">{copy('inStock')}</span>
                  {s.have.map((h) => h.name).join(', ')}
                </p>
                {s.missing.length > 0 && (
                  <p className="text-subhead text-label-primary break-words" data-testid="cook-missing">
                    <span className="font-semibold">{copy('missing')}</span>
                    {s.missing.map((m) => m.name).join(', ')}
                  </p>
                )}
                <details className="rounded-xl bg-[var(--surface-fill)] px-3">
                  <summary className="min-h-[44px] cursor-pointer py-3 text-footnote">{copy('cookMatchDetails')}</summary>
                  {s.have.some(item => item.match === undefined) && <p className="mb-2 text-footnote">{copy('cookMatchUnknown')}</p>}
                  <ul className="pb-3 space-y-2">{s.have.map(item => <li key={item.ingredientId} className="text-footnote break-words"><span className="font-semibold">{item.name}</span>{' · '}{copy(item.match === 'linked' ? 'cookMatchLinked' : item.match === 'name' ? 'cookMatchName' : 'cookMatchUnknown')}</li>)}</ul>
                </details>
                <div className="flex flex-wrap items-start gap-2">
                  {canOpenRecipes && (
                    <Link
                      href={`/dashboard/meals/recipes/${encodeURIComponent(s.recipeId)}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 text-subhead text-[var(--accent-text)]"
                    >
                      <BookOpen className="w-4 h-4" aria-hidden="true" />
                      <span>
                        {copy('viewRecipe')}<span className="sr-only">: {s.title}</span>
                      </span>
                    </Link>
                  )}
                  <AddToGroceriesButton
                      className="flex-1 min-w-[14rem]"
                      recipeId={s.recipeId}
                      ingredientIds={s.missing.length ? s.missing.map((m) => m.ingredientId) : undefined}
                      label={s.missing.length ? copy('addMissing', { count: s.missing.length }) : copy('cookReviewGroceries')}
                  />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

export function LocationSection({
  location,
  items,
  canWrite,
  filtered,
  onEdit,
}: {
  location: InventoryLocation
  items: InventoryItemDto[]
  canWrite: boolean
  filtered: boolean
  onEdit: (item: InventoryItemDto) => void
}) {
  const headingId = `inventory-${location}`
  const copy = useInventoryCopy()
  const locale = useDisplayLocale()
  return (
    <section aria-labelledby={headingId} data-testid="inventory-location" data-location={location}>
      <h2 id={headingId} className="section-header">
        {copy(location)} <span className="text-label-tertiary">({items.length})</span>
      </h2>
      <div className="card-apple overflow-hidden">
        {items.length === 0 ? (
          <p className="p-4 text-subhead text-label-secondary">
            {copy(filtered ? ({ fridge: 'matchesFridge', freezer: 'matchesFreezer', pantry: 'matchesPantry' } as const)[location] : ({ fridge: 'nothingFridge', freezer: 'nothingFreezer', pantry: 'nothingPantry' } as const)[location])}
          </p>
        ) : (
          <ul className="divide-y divide-[var(--surface-separator)]">
            {items.map((item) => {
              const body = (
                <>
                  {/* A minimum width lets the badge wrap under a long name on a phone instead of squeezing it. */}
                  <span className="flex-1 min-w-[9rem]">
                    <span className="block text-body text-label-primary break-words">{item.name}</span>
                    <span className="block text-footnote text-label-secondary break-words">{itemMeta(item, locale, copy)}</span>
                  </span>
                  <ExpiryBadge status={item.expiry.status} daysLeft={item.expiry.daysLeft} dateKind={asDateKind(item.date_kind)} />
                </>
              )
              return (
                <li key={item.id} data-testid="inventory-item" data-item-id={item.id}>
                  {canWrite ? (
                    <button
                      type="button"
                      onClick={() => onEdit(item)}
                      className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 min-h-[52px] text-left active:bg-[var(--surface-fill-secondary)]"
                    >
                      {/* Named by its content so the visible row stays in the spoken name (WCAG 2.5.3). */}
                      <span className="sr-only">{copy('editAction')} </span>
                      {body}
                      <ChevronRight className="w-4 h-4 shrink-0 text-label-tertiary" aria-hidden="true" />
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 min-h-[52px]">{body}</div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}

export function HistorySection({
  entries,
  canWrite,
  onUndo,
  onRestock,
}: {
  entries: HistoryEntry[]
  canWrite: boolean
  onUndo: (entry: HistoryEntry) => void
  onRestock?: (entry: HistoryEntry) => void
}) {
  const copy = useInventoryCopy()
  const locale = useDisplayLocale()
  return (
    <section aria-labelledby="inventory-history" data-testid="inventory-history">
      <h2 id="inventory-history" className="section-header">
        {copy('history')}
      </h2>
      <div className="card-apple overflow-hidden">
        <ul className="divide-y divide-[var(--surface-separator)]">
          {entries.map((e) => (
            <li key={e.id} data-testid="history-item" className="px-4 py-3 min-h-[52px] flex flex-wrap items-center gap-x-3 gap-y-2">
              <History className="w-4 h-4 shrink-0 text-label-tertiary" aria-hidden="true" />
              <span className="flex-1 min-w-[10rem]">
                <span className="block text-body text-label-primary break-words"><InventoryText feedback={historyText(e)} /></span>
                <span className="block text-footnote text-label-secondary">
                  {new Date(e.created_at).toLocaleString(locale, {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                  {e.undone_at ? copy('undone') : ''}
                </span>
              </span>
              {canWrite && e.undoable === true && (
                <ActionButton icon={Undo2} label={copy('undoHistory', { change: historyCopy(e, copy) })} onClick={() => onUndo(e)}>
                  {copy('undo')}
                </ActionButton>
              )}
              {canWrite && onRestock && e.item_id && !e.undone_at && <button type="button" className="btn-plain min-h-[44px]" onClick={() => onRestock(e)}>{copy('restock')}</button>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
