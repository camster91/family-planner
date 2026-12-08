'use client'

/**
 * Food inventory page (#263, #158/#121): items grouped by fridge / freezer /
 * pantry, "Past use-by" (don't eat), "Use soon" (a passed best-before day and
 * anything due within 3 days), "What can I cook" (saved recipes ranked by
 * in-stock coverage, with one tap to add the missing ingredients to groceries
 * through the #253 `from-recipe` flow), search and filters, and a short
 * history of what was used or thrown away.
 *
 * - "Used it" (all or part) and "Throw away" run at once and offer Undo in a
 *   toast (docs/product/NAVIGATION.md "Undo over confirm"); the history list
 *   keeps Undo available after the toast is gone. "Remove" (added by
 *   mistake) keeps its confirm, because it deletes the item and its history.
 * - Every write sends an `Idempotency-Key`, one per logical change, reused for
 *   a retry of the same change.
 * - Offline: nothing is queued. The app-wide banner says it is offline; the
 *   page adds when its list was loaded and that changes need a connection,
 *   and a write says it needs a connection. A failed refresh keeps
 *   the last data and says when it was loaded.
 * - Dates are always written out, and best-before and use-by never share
 *   words ("Best before was yesterday" vs "Past use-by — don't eat"); colour
 *   only reinforces them. Targets are at least 44×44.
 */
import * as React from 'react'
import { InventoryCookingSheet } from '@/components/inventory/InventoryCookingSheet'
import type { CookingReviewSource } from '@/lib/inventory-cooking-review-contract'
import { Camera, History, Plus, Refrigerator, WifiOff } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/Skeleton'
import { useUndoToast } from '@/components/ui/toast'
import { useOnline } from '@/components/ui/use-online'
import { useHydrated } from '@/components/ui/use-hydrated'
import { useDisplayLocale } from '@/components/ui/use-display-locale'
import { BarcodeFoodDialog } from '@/components/inventory/BarcodeFoodDialog'
import { InventoryRestockSheet } from '@/components/inventory/InventoryRestockSheet'
import { InventoryRecoveryProvider, InventoryRecoveryPanel, useInventoryWrites, useInventoryRecoveryBlocked } from '@/components/inventory/InventoryRecovery'
import { makeInventoryChangeIntent, type InventoryChangeIntent } from '@/lib/inventory-change-client'
import type { InventoryChangeOperation } from '@/lib/inventory-change-contract'
import { readInventorySnapshot, INVENTORY_ITEM_PAGE_SIZE, INVENTORY_ITEM_MAX_PAGES, type InventoryReadAccess } from '@/lib/inventory-reader'
import { inventoryReadScopeValue } from '@/lib/inventory-read-scope'
import { ScanFridgeDialog } from './ScanFridgeDialog'
import { Dialog } from '@/components/ui/dialog'
import { usePendingFormNavigationController } from '@/components/layout/pending-form-navigation'
import { useFeatureEnabled } from '@/components/providers/features-provider'
import { cn } from '@/lib/utils'
import { toDateOnlyLocal } from '@/lib/dates'
import {
  INVENTORY_LOCATIONS,
  type InventoryCategory,
  type InventoryItemDto,
  type InventoryLocation,
} from '@/lib/inventory'
import { inventoryFeedback as feedback, type InventoryFeedback } from '@/i18n/inventory'
import { InventoryText, useInventoryCopy } from './inventory-copy'
import { ItemModal } from './inventory-client/ItemModal'
import { CookSection, HistorySection, LocationSection } from './inventory-client/item-sections'
import { FilterBar, InventoryLocations, PastUseBySection, UseSoonSection } from './inventory-client/overview-sections'
import {
  type AdjustKind,
  type AdjustTarget,
  formatAmount,
  formatClock,
  type HistoryEntry,
  isOffline,
  type Load,
  type PageData,
  type PendingStockChange,
  StockEditSummary,
} from './inventory-client/shared'

export const OFFLINE_WRITE_MESSAGE = "You're offline. Connect to the internet to change the inventory."

type InventoryClientProps = {
  cookingSource?: CookingReviewSource
  canWrite: boolean
  canOpenRecipes: boolean
  intakeContext?: { userId: string; familyId: string }
  canScan?: boolean
  scanProviderName?: string
  scanMaxBytes?: number
  canCaptureDocuments?: boolean
  recoveryRequired?: boolean
}
export default function InventoryClient(props: InventoryClientProps) {
  return <InventoryRecoveryProvider required={props.recoveryRequired ?? false} original={props.intakeContext}><InventoryContent {...props} /></InventoryRecoveryProvider>
}
function InventoryContent({
  cookingSource,
  canWrite,
  canOpenRecipes,
  canScan = false,
  scanProviderName,
  scanMaxBytes,
  canCaptureDocuments = false,
  intakeContext,
}: InventoryClientProps) {
  const copy = useInventoryCopy()
  const { change: sendStockChange } = useInventoryWrites()
  const recoveryBlocked = useInventoryRecoveryBlocked()
  const readScope = intakeContext ? inventoryReadScopeValue(intakeContext) : undefined
  // The scope this page opened with; a different one later blocks reads.
  const [originalReadScope] = React.useState(readScope)
  const scopeRef = React.useRef(readScope)
  const [readAccessLost, setReadAccessLost] = React.useState<InventoryReadAccess>(null)
  const readBlocked = readAccessLost !== null || readScope !== originalReadScope
  // Read by stock-change callbacks after their requests settle; load() also
  // marks a lost read as blocked at once, before the next render.
  const blockedRef = React.useRef(readBlocked)
  React.useLayoutEffect(() => {
    scopeRef.current = readScope
    blockedRef.current = readBlocked
  })
  const readGeneration = React.useRef(0)
  const readRequest = React.useRef<AbortController | null>(null)
  const mounted = React.useRef(true)
  const [refreshing, setRefreshing] = React.useState(false)
  const readRecoveryRef = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => { if (readBlocked) readRecoveryRef.current?.focus() }, [readBlocked])
  const lastHistory = React.useRef<HistoryEntry[]>([])
  const mealsOn = useFeatureEnabled('meals')
  const listsOn = useFeatureEnabled('lists')
  const online = useOnline()
  const displayLocale = useDisplayLocale()
  const showUndo = useUndoToast()
  const [data, setData] = React.useState<Load<PageData>>({ state: 'loading' })
  const [loadedAt, setLoadedAt] = React.useState<Date | null>(null)
  const [refreshFailed, setRefreshFailed] = React.useState(false)
  const [editing, setEditing] = React.useState<{ mode: 'add' } | { mode: 'edit'; item: InventoryItemDto } | null>(null)
  const addItemRef = React.useRef<HTMLButtonElement>(null)
  const focusAddAfterEdit = React.useRef(false)
  const [notice, setNotice] = React.useState<{ text: InventoryFeedback; error?: boolean } | null>(null)
  const [scanning, setScanning] = React.useState(false)
  const [barcodeScanning, setBarcodeScanning] = React.useState(false)
  const [cookingOpen, setCookingOpen] = React.useState(!!cookingSource)
  // A new cooking source (another recipe, meal or serving count) reopens or
  // closes the sheet while rendering (previous-value pattern).
  const cookingKey = JSON.stringify([cookingSource?.kind, cookingSource?.id, cookingSource?.kind === 'recipe' ? cookingSource.servings : undefined])
  const [shownCookingKey, setShownCookingKey] = React.useState(cookingKey)
  if (shownCookingKey !== cookingKey) {
    setShownCookingKey(cookingKey)
    setCookingOpen(!!cookingSource)
  }
  const [restockItem, setRestockItem] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [stockChange, setStockChange] = React.useState<PendingStockChange | null>(null)
  const stockChangeRef = React.useRef<PendingStockChange | null>(null)
  const stockFlight = React.useRef(false)
  const [stockSending, setStockSending] = React.useState(false)
  const stockNavigation = usePendingFormNavigationController(stockChange !== null)

  const [query, setQuery] = React.useState('')
  const [whereFilter, setWhereFilter] = React.useState<InventoryLocation | 'all'>('all')
  const [categoryFilter, setCategoryFilter] = React.useState<InventoryCategory | 'all'>('all')
  const hasData = React.useRef(false)

  // Run after the removed Dialog has restored its opener. A timer can fire
  // before that cleanup and have its focus overwritten by the old row.
  React.useEffect(() => {
    if (!editing && focusAddAfterEdit.current) {
      focusAddAfterEdit.current = false
      addItemRef.current?.focus()
    }
  }, [editing])

  // The async half of every read: fetch, then show the result if this read is
  // still the current one. All of its state updates happen after the fetch.
  const fetchSnapshot = React.useCallback((own: number) => {
    const request = new AbortController()
    readRequest.current = request
    const current = () => mounted.current && own === readGeneration.current
    return readInventorySnapshot({ scope: readScope, today: toDateOnlyLocal(new Date()), mealsOn, signal: request.signal }).then((snapshot) => {
      try {
        if (!current()) return
        if (snapshot.accessLost) {
          blockedRef.current = true
          setReadAccessLost(snapshot.accessLost)
          hasData.current = false
          lastHistory.current = []
          setLoadedAt(null)
          setData({ state: 'error' })
          return
        }
        const { list, useSoon: soon, cook: cooked, history } = snapshot
        if (list.state !== 'ready' || soon.state !== 'ready') {
          if (hasData.current) setRefreshFailed(true)
          else setData({ state: 'error' })
          return
        }
        blockedRef.current = false
        setReadAccessLost(null)
        hasData.current = true
        setRefreshFailed(false)
        setLoadedAt(new Date())
        if (history.state === 'ready') lastHistory.current = history.data.adjustments
        setData({ state: 'ready', data: { items: list.data.items, capped: list.data.capped, useSoon: soon.data.items, cook: cooked,
          history: history.state === 'ready' ? history.data.adjustments : lastHistory.current.map(entry => ({ ...entry, undoable: false })), historyFailed: history.state !== 'ready' } })
      } finally { if (current()) setRefreshing(false) }
    }, (error: unknown) => {
      if (current()) setRefreshing(false)
      throw error
    })
  }, [mealsOn, readScope])

  // A read asked for by the person or by a finished change.
  const load = React.useCallback(async () => {
    const own = ++readGeneration.current
    readRequest.current?.abort()
    if (readScope !== originalReadScope) {
      setRefreshing(false)
      blockedRef.current = true
      setReadAccessLost('context')
      hasData.current = false
      lastHistory.current = []
      setLoadedAt(null)
      setData({ state: 'error' })
      return
    }
    if (isOffline()) { setRefreshing(false); if (!hasData.current) setData({ state: 'error' }); return }
    setRefreshing(true)
    if (!hasData.current) setData({ state: 'loading' })
    await fetchSnapshot(own)
  }, [fetchSnapshot, readScope, originalReadScope])

  // Opening the page, a new read scope or meals setting, and the connection
  // coming back each start a read. The visible state for it (scope lost,
  // offline, or refreshing) is set while rendering (previous-value pattern);
  // the effect below only fetches. Nothing starts before hydration, so the
  // server markup and the first client render match.
  const hydrated = useHydrated()
  const readKey = JSON.stringify([readScope ?? null, mealsOn])
  const [shownOnline, setShownOnline] = React.useState(online)
  const onlineReturned = online && !shownOnline
  if (shownOnline !== online) setShownOnline(online)
  const [shownRead, setShownRead] = React.useState<{ key: string | null; mode: 'lost' | 'offline' | 'fetch' | null }>({ key: null, mode: null })
  if (hydrated && (shownRead.key !== readKey || onlineReturned)) {
    let mode: 'lost' | 'offline' | 'fetch'
    if (readScope !== originalReadScope) {
      mode = 'lost'
      setRefreshing(false)
      setReadAccessLost('context')
      setLoadedAt(null)
      setData({ state: 'error' })
    } else if (isOffline()) {
      mode = 'offline'
      setRefreshing(false)
      if (data.state !== 'ready') setData({ state: 'error' })
    } else {
      mode = 'fetch'
      setRefreshing(true)
      if (data.state !== 'ready') setData({ state: 'loading' })
    }
    setShownRead({ key: readKey, mode })
  }

  React.useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; readGeneration.current++; readRequest.current?.abort() }
  }, [])

  React.useEffect(() => {
    if (!shownRead.mode) return
    const own = ++readGeneration.current
    readRequest.current?.abort()
    if (shownRead.mode === 'lost') {
      blockedRef.current = true
      hasData.current = false
      lastHistory.current = []
    } else if (shownRead.mode === 'fetch') {
      void fetchSnapshot(own)
    }
  }, [shownRead, fetchSnapshot])

  const afterChange = async (message: InventoryFeedback) => {
    setEditing(null)
    setScanning(false)
    setNotice({ text: message })
    await load()
  }

  async function runStockChange(pending: PendingStockChange): Promise<InventoryFeedback | null> {
    if (blockedRef.current) return feedback('readScopeChanged')
    if (stockFlight.current || stockChangeRef.current !== pending) return feedback('stockChangePending')
    stockFlight.current = true
    setStockSending(true)
    const operation = pending.operation
    try {
      const result = await sendStockChange(pending.intent)
      if (result.kind === 'unknown' || (result.kind === 'refused' && pending.uncertain)) {
        pending.uncertain = true
        setStockChange({ ...pending })
        if (result.kind === 'refused') void load()
        return feedback('stockChangeUnknown')
      }
      stockChangeRef.current = null
      setStockChange(null)
      await stockNavigation.releaseBeforeNavigation()
      if (result.kind === 'confirmed') {
        if (operation.kind === 'edit' || operation.kind === 'remove') focusAddAfterEdit.current = true
        setEditing(null)
        await load()
        if (!mounted.current || blockedRef.current || scopeRef.current !== originalReadScope) return null
        if (operation.kind === 'undo') {
          setNotice({ text: feedback('undoSuccess', { name: pending.name }) })
        } else if (operation.kind === 'edit' || operation.kind === 'remove') {
          setNotice({ text: feedback(operation.kind === 'edit' ? 'savedName' : 'removedName', { name: pending.name }) })
        } else {
          const amount = operation.kind === 'consume' ? operation.amount : null
          const partial = amount !== null
          const params = { name: pending.name, amount: `${amount === null ? '' : formatAmount(amount)}${pending.unit ? ` ${pending.unit}` : ''}` }
          const title = feedback(operation.kind === 'discard' ? 'threwName' : partial ? 'usedAmount' : 'usedName', params)
          setNotice({ text: feedback('stockChangeConfirmed', { name: pending.name }) })
          if ('adjustmentId' in result.receipt) {
            const adjustmentId = result.receipt.adjustmentId
            showUndo({ title: <InventoryText feedback={title} />, onUndo: () => void undo(adjustmentId, pending.name) })
          }
        }
        return null
      }
      const message = feedback(result.kind === 'removed' ? 'stockChangeRemoved' : result.kind === 'not_applied' ? 'stockChangeNotApplied' : 'stockChangeRefused')
      if (result.kind === 'not_applied' || result.kind === 'removed') setEditing(null)
      setNotice({ text: message, error: true })
      await load()
      return message
    } finally {
      stockFlight.current = false
      setStockSending(false)
      setBusy(null)
    }
  }

  async function startStockChange(operation: InventoryChangeOperation, name: string, unit?: string | null): Promise<InventoryFeedback | null> {
    if (blockedRef.current || scopeRef.current !== originalReadScope) return feedback('readScopeChanged')
    if (stockChangeRef.current || stockFlight.current) return feedback('stockChangePending')
    if (isOffline()) return feedback('offlineWrite')
    if (!intakeContext) return feedback('stockChangeContext')
    let intent: InventoryChangeIntent
    try { intent = makeInventoryChangeIntent(operation, intakeContext) }
    catch { return feedback('stockChangeRefresh') }
    const pending = { intent, operation, name, unit, uncertain: false }
    stockChangeRef.current = pending
    setStockChange(pending)
    setBusy(operation.kind === 'undo' ? operation.adjustment_id : operation.item_id)
    return runStockChange(pending)
  }

  async function undo(adjustmentId: string, name: string) {
    const error = await startStockChange({ kind: 'undo', adjustment_id: adjustmentId }, name)
    if (error) setNotice({ text: error, error: true })
  }

  /** Reviewed amount uses the same loaded version/unit; no silent conversion or rebasing. */
  const adjust = async (target: AdjustTarget, kind: AdjustKind, amount: number | null = null): Promise<InventoryFeedback | null> => {
    const current = data.state === 'ready' ? data.data.items.find(item => item.id === target.id) : undefined
    const expectedVersion = target.version ?? current?.updated_at
    if (!expectedVersion) return feedback('stockChangeRefresh')
    return startStockChange(kind === 'consume' ? { kind, item_id: target.id, expected_version: expectedVersion, amount } : { kind, item_id: target.id, expected_version: expectedVersion }, target.name, target.unit ?? current?.unit)
  }

  const quickAdjust = async (target: AdjustTarget, kind: AdjustKind) => {
    const err = await adjust(target, kind)
    if (err) setNotice({ text: err, error: true })
  }

  const ready = data.state === 'ready' ? data.data : null
  const pastUseBy = React.useMemo(
    () =>
      (ready?.items ?? [])
        .filter((i) => i.expiry.status === 'past_use_by')
        .sort((a, b) => (a.expires_on ?? '').localeCompare(b.expires_on ?? '') || a.name.localeCompare(b.name)),
    [ready]
  )

  const filtersOn = query.trim() !== '' || whereFilter !== 'all' || categoryFilter !== 'all'
  const filtered = React.useMemo(() => {
    const items = ready?.items ?? []
    const needle = query.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
    return items.filter(
      (i) =>
        (!needle || i.name.toLowerCase().includes(needle)) &&
        (whereFilter === 'all' || i.location === whereFilter) &&
        (categoryFilter === 'all' || i.category === categoryFilter)
    )
  }, [ready, query, whereFilter, categoryFilter])

  const grouped = React.useMemo(() => {
    const out: Record<InventoryLocation, InventoryItemDto[]> = { fridge: [], freezer: [], pantry: [] }
    for (const item of filtered) out[item.location].push(item)
    // Soonest date first, undated last, then by name.
    for (const loc of INVENTORY_LOCATIONS) {
      out[loc].sort(
        (a, b) =>
          (a.expires_on ?? '9999-12-31').localeCompare(b.expires_on ?? '9999-12-31') || a.name.localeCompare(b.name)
      )
    }
    return out
  }, [filtered])

  const clearFilters = () => {
    setQuery('')
    setWhereFilter('all')
    setCategoryFilter('all')
  }

  const openAdd = () => {
    if (recoveryBlocked) return
    if (isOffline()) {
      setNotice({ text: feedback('offlineWrite'), error: true })
      return
    }
    setEditing({ mode: 'add' })
  }

  return (
    <>
    {readBlocked && <EmptyState icon={WifiOff} title={copy('readAccessTitle')} description={copy(readAccessLost === 'unsupported' ? 'readScopeUnsupported' : 'readScopeChanged')} action={<button type="button" className="btn-tinted min-h-[44px]" ref={readRecoveryRef} disabled={refreshing} onClick={() => { if (readScope !== originalReadScope) window.location.reload(); else void load() }}>{copy(readScope !== originalReadScope ? 'readReopen' : 'tryAgain')}</button>} />}
    <div hidden={readBlocked} inert={readBlocked} className="min-w-0 space-y-6">
      <InventoryRecoveryPanel suspended={readBlocked} onChanged={() => void load()} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-large-title font-display">{copy('title')}</h1>
          <p className="text-subhead text-label-secondary mt-0.5">
            {copy('subtitle')}
          </p>
        </div>
        <button type="button" className="btn-plain min-h-[44px]" disabled={refreshing || !online} onClick={() => void load()}>{copy(refreshing ? 'readRefreshing' : 'readRefresh')}</button>
        {(canWrite || canScan) && (
          <div className="flex flex-wrap gap-2">
            {canScan && (
              <button type="button" className="btn-tinted min-h-[44px]" disabled={recoveryBlocked} onClick={() => setScanning(true)}>
                <Camera className="w-4 h-4" aria-hidden="true" />
                <span>{copy('scanFridge')}</span>
              </button>
            )}
            {canWrite && <button type="button" className="btn-tinted min-h-[44px]" disabled={recoveryBlocked} onClick={() => setBarcodeScanning(true)}>{copy('scanFood')}</button>}
            {canWrite && (
              <button ref={addItemRef} type="button" className="btn-tinted min-h-[44px]" disabled={recoveryBlocked} onClick={openAdd}>
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>{copy('addItem')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div role="status" aria-live="polite" className="empty:hidden" data-testid="inventory-notice">
        {notice && (
          <p className={cn('text-subhead', notice.error ? 'text-[var(--danger-text)]' : 'text-label-secondary')}>
            <InventoryText feedback={notice.text} />
          </p>
        )}
      </div>

      {ready && (!online || refreshFailed) && loadedAt && (
        <div
          role="status"
          data-testid="inventory-connection"
          className="flex flex-wrap items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--surface-separator)] bg-[var(--surface-elevated)] px-4 py-3 text-subhead text-label-primary"
        >
          {/* Offline, the app-wide banner says so; this notice is about the saved list. */}
          {online ? (
            <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-label-secondary" aria-hidden="true" />
          ) : (
            <History className="mt-0.5 h-5 w-5 shrink-0 text-label-secondary" aria-hidden="true" />
          )}
          <span className="flex-1 min-w-[12rem]">
            {!online
              ? copy('savedOffline', { time: formatClock(loadedAt, displayLocale) })
              : copy('stale', { time: formatClock(loadedAt, displayLocale) })}
          </span>
          {online && (
            <button type="button" className="btn-tinted min-h-[44px]" onClick={load}>
              {copy('tryAgain')}
            </button>
          )}
        </div>
      )}

      {data.state === 'error' ? (
        <EmptyState
          icon={online ? Refrigerator : WifiOff}
          glyphColor="meals"
          title={copy('loadFailed')}
          description={online ? copy('connectionRetry') : copy('loadOffline')}
          action={
            <button type="button" className="btn-tinted min-h-[44px]" onClick={load}>
              {copy('tryAgain')}
            </button>
          }
        />
      ) : data.state === 'loading' ? (
        <div className="space-y-3" role="status" aria-label={copy('loading')}>
          {[0, 1].map((i) => (
            <div key={i} className="card-apple p-4 space-y-3">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {pastUseBy.length > 0 && (
            <PastUseBySection items={pastUseBy} canWrite={canWrite} busy={busy} onDiscard={(t) => quickAdjust(t, 'discard')} />
          )}
          <div className="grid min-w-0 grid-cols-1 items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" data-testid="inventory-overview">
            <InventoryLocations
              items={data.data.items}
              where={whereFilter}
              onWhere={setWhereFilter}
              capped={data.data.capped}
            />
            <UseSoonSection
              acrossLocations={whereFilter !== 'all'}
              items={data.data.useSoon}
              canWrite={canWrite}
              busy={busy}
              onAdjust={(t, kind) => quickAdjust(t, kind)}
            />
          </div>
          {data.data.items.length === 0 ? (
            <EmptyState
              icon={Refrigerator}
              glyphColor="meals"
              title={copy('nothingTracked')}
              description={
                canWrite
                  ? copy('emptyWriter')
                  : copy('emptyReader')
              }

            />
          ) : (
            <>
              <FilterBar
                query={query}
                onQuery={setQuery}
                where={whereFilter}
                onWhere={setWhereFilter}
                category={categoryFilter}
                onCategory={setCategoryFilter}
                shown={filtered.length}
                total={data.data.items.length}
                filtersOn={filtersOn}
                onClear={clearFilters}
              />
              {data.data.capped && (
                <p className="text-footnote text-label-secondary" data-testid="items-capped">
                  {copy('capped', { count: (INVENTORY_ITEM_PAGE_SIZE * INVENTORY_ITEM_MAX_PAGES).toLocaleString(displayLocale) })}
                </p>
              )}
              {filtersOn && filtered.length === 0 ? (
                <div className="card-apple p-4 flex flex-wrap items-center justify-between gap-2" data-testid="no-matches">
                  <p className="text-subhead text-label-secondary">{copy('noMatches')}</p>
                  <button type="button" className="btn-tinted min-h-[44px]" onClick={clearFilters}>
                    {copy('clearSearch')}
                  </button>
                </div>
              ) : (
                <div className={cn('grid min-w-0 grid-cols-1 items-start gap-6', whereFilter === 'all' && 'xl:grid-cols-3')}>
                  {INVENTORY_LOCATIONS.filter((loc) => whereFilter === 'all' || whereFilter === loc).map((loc) => (
                    <LocationSection
                      key={loc}
                      location={loc}
                      items={grouped[loc]}
                      canWrite={canWrite}
                      filtered={filtersOn}
                      onEdit={(item) => setEditing({ mode: 'edit', item })}
                    />
                  ))}
                </div>
              )}
            </>
          )}
          {(mealsOn || data.data.history.length > 0 || data.data.historyFailed) && (
            <div className={cn('grid min-w-0 grid-cols-1 items-start gap-6', mealsOn && data.data.history.length > 0 && 'xl:grid-cols-2')} data-testid="inventory-secondary">
              {mealsOn && <CookSection load={data.data.cook} onRetry={load} canOpenRecipes={canOpenRecipes} />}
              {data.data.historyFailed && <p role="status" className="card-apple p-4 text-subhead">{copy(data.data.history.length ? 'readHistoryUnavailable' : 'readHistoryUnavailableEmpty')}</p>}
              {data.data.history.length > 0 && (
                <HistorySection entries={data.data.history} canWrite={canWrite} onUndo={(e) => undo(e.id, e.item_name)} onRestock={listsOn && intakeContext && !recoveryBlocked ? (e) => setRestockItem(e.item_id) : undefined} />
              )}
            </div>
          )}
        </>
      )}

      {stockChange && <Dialog open={!readBlocked} variant="form" title={copy(stockSending ? 'stockChangeSaving' : 'stockChangeRecovery')} testId="inventory-change-recovery">
        <p className="text-body break-words">{stockChange.name}</p>
        <p className="text-subhead">{copy(stockChange.operation.kind === 'undo' ? 'undo' : stockChange.operation.kind === 'discard' ? 'throwAway' : stockChange.operation.kind === 'edit' ? 'save' : stockChange.operation.kind === 'remove' ? 'remove' : 'usedIt')}</p>
        {stockChange.operation.kind === 'consume' && stockChange.operation.amount !== null && <p className="text-subhead">{formatAmount(stockChange.operation.amount)} {stockChange.unit ?? ''}</p>}
        <StockEditSummary operation={stockChange.operation} />
        {stockChange.operation.kind === 'remove' && <p className="text-footnote">{copy('removeConfirm', { name: stockChange.name })}</p>}
        <p role="status" className="text-footnote">{copy(stockSending ? 'stockChangeSaving' : 'stockChangeUnknown')}</p>
        <button type="button" className="btn-tinted min-h-[44px] w-full" disabled={stockSending} onClick={() => { const pending = stockChangeRef.current; if (pending) void runStockChange(pending); }}>{copy(stockSending ? 'saving' : 'intakeRetry')}</button>
      </Dialog>}

      {barcodeScanning && <BarcodeFoodDialog onVerifyAccess={() => void load()} suspended={readBlocked} initialContext={intakeContext} onClose={() => setBarcodeScanning(false)} onDone={(count) => { setBarcodeScanning(false); afterChange(feedback('barcodeAdded', { count })); }} />}
      {scanning && <ScanFridgeDialog providerName={scanProviderName} maxUploadBytes={scanMaxBytes} onVerifyAccess={() => void load()} suspended={readBlocked} canCaptureDocuments={canCaptureDocuments} initialContext={intakeContext} onClose={() => setScanning(false)} onDone={(message) => afterChange({ raw: message })} onFeedback={afterChange} />}

      {cookingOpen && cookingSource && mealsOn && canWrite && intakeContext && <InventoryCookingSheet key={JSON.stringify(cookingSource)} source={cookingSource} context={intakeContext} items={ready?.items ?? []} capped={ready?.capped ?? false} suspended={readBlocked || !!editing || !!stockChange} disabled={recoveryBlocked || refreshing || refreshFailed || !ready} onClose={() => setCookingOpen(false)} onChoose={item => { if (!readBlocked && !recoveryBlocked && !refreshing && !refreshFailed) setEditing({ mode: 'edit', item }) }} />}

      {editing && (
        <ItemModal
          mode={editing.mode}
          suspended={readBlocked || !!stockChange || !!restockItem}
          onVerifyAccess={() => void load()}
          initialContext={intakeContext}
          initial={editing.mode === 'edit' ? editing.item : undefined}
          onRestock={editing.mode === 'edit' && listsOn && intakeContext && !recoveryBlocked ? () => setRestockItem(editing.item.id) : undefined}
          onClose={() => setEditing(null)}
          onDone={(message) => {
            focusAddAfterEdit.current = true
            void afterChange(message)
          }}
          onAdjust={adjust}
          onChangeStock={startStockChange}
        />
      )}
      {restockItem && <InventoryRestockSheet key={restockItem} itemId={restockItem} context={intakeContext} suspended={readBlocked} disabled={recoveryBlocked} onClose={() => setRestockItem(null)} onChanged={() => void load()} />}
    </div>
    </>
  )
}
