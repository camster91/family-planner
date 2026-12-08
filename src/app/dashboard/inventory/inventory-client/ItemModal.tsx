'use client'

// Add or edit one item, including partial use, throw away and remove.
import * as React from 'react'
import { Trash2, Utensils } from 'lucide-react'
import { FoodDescriptionDraft } from '@/components/inventory/FoodDescriptionDraft'
import { useInventoryWrites } from '@/components/inventory/InventoryRecovery'
import type { InventoryChangeOperation } from '@/lib/inventory-change-contract'
import { makeInventoryIntakeIntent, readInventoryIntakeContext, type IntakeContext, type IntakeIntent } from '@/lib/inventory-intake-client'
import { Dialog } from '@/components/ui/dialog'
import { usePendingFormNavigationController } from '@/components/layout/pending-form-navigation'
import { cn } from '@/lib/utils'
import {
  DATE_KINDS,
  INVENTORY_CATEGORIES,
  INVENTORY_LOCATIONS,
  asCategory,
  asDateKind,
  type DateKind,
  type InventoryCategory,
  type InventoryItemDto,
  type InventoryLocation,
} from '@/lib/inventory'
import { inventoryFeedback as feedback, type InventoryFeedback } from '@/i18n/inventory'
import { InventoryText, useInventoryCopy } from '../inventory-copy'
import { type AdjustKind, type AdjustTarget, amountText, isOffline } from './shared'

export function ItemModal({
  mode,
  suspended = false,
  onVerifyAccess,
  initial,
  initialContext,
  onClose,
  onDone,
  onAdjust,
  onChangeStock,
  onRestock,
}: {
  mode: 'add' | 'edit'
  suspended?: boolean
  onVerifyAccess?: () => void
  initial?: InventoryItemDto
  initialContext?: IntakeContext
  onClose: () => void
  onDone: (message: InventoryFeedback) => void
  onChangeStock: (operation: InventoryChangeOperation, name: string) => Promise<InventoryFeedback | null>
  onRestock?: () => void
  onAdjust: (
    target: AdjustTarget,
    kind: AdjustKind,
    amount: number | null,
  ) => Promise<InventoryFeedback | null>
}) {
  const copy = useInventoryCopy()
  const [name, setName] = React.useState(initial?.name ?? '')
  const { intake: sendIntake } = useInventoryWrites()
  const [location, setLocation] = React.useState<InventoryLocation>(initial?.location ?? 'fridge')
  const [amount, setAmount] = React.useState(initial?.amount != null ? String(initial.amount) : '')
  const [unit, setUnit] = React.useState(initial?.unit ?? '')
  const [expiresOn, setExpiresOn] = React.useState(initial?.expires_on ?? '')
  const [dateKind, setDateKind] = React.useState<DateKind>(asDateKind(initial?.date_kind))
  const [category, setCategory] = React.useState<InventoryCategory | ''>(asCategory(initial?.category) ?? '')
  const [purchasedOn, setPurchasedOn] = React.useState(initial?.purchased_on ?? '')
  const [openedOn, setOpenedOn] = React.useState(initial?.opened_on ?? '')
  const [used, setUsed] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<InventoryFeedback | null>(null)
  const titleId = React.useId()
  const nameRef = React.useRef<HTMLInputElement>(null)
  const keepRef = React.useRef<HTMLButtonElement>(null)
  const mutationRef = React.useRef(false)
  const [showRemove, setShowRemove] = React.useState(false)
  const [showDetails, setShowDetails] = React.useState(
    Boolean(initial?.category || initial?.purchased_on || initial?.opened_on),
  )
  // Freeze the actor/family captured when the sheet opened; never rebase a save.
  const [context, setContext] = React.useState<IntakeContext | null>(initialContext ?? null)
  const createAttempt = React.useRef<IntakeIntent | null>(null)
  const [uncertain, setUncertain] = React.useState(false)
  const locked = saving || uncertain
  React.useEffect(() => {
    if (mode !== 'add' || initialContext) return
    let active = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10000)
    void readInventoryIntakeContext(controller.signal).then((value) => {
      if (active) setContext(value)
    }).catch(() => {
      if (active) setError(feedback('manualIntakeContextFailed'))
    }).finally(() => clearTimeout(timer))
    return () => { active = false; clearTimeout(timer); controller.abort() }
  }, [mode, initialContext])

  // Manual intake owns this sheet's recovery. Edit/consume/remove are owned
  // by the parent's stock-change recovery, including its Back sentinel. Two
  // sentinels for the same stock request can strand the parent's release after
  // an unknown result, leaving the editor open after the request is confirmed.
  // Local dismissal stays locked for every in-flight mutation in either mode.
  const navigation = usePendingFormNavigationController(mode === 'add' && locked)

  const guardedClose = React.useCallback(() => {
    if (mutationRef.current || createAttempt.current) return
    onClose()
  }, [onClose])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (mutationRef.current || suspended) return
    const trimmed = name.trim()
    if (!trimmed) {
      setError(feedback('enterName'))
      return
    }
    const parsedAmount = amount.trim() === '' ? null : Number(amount)
    if (parsedAmount !== null && (!Number.isFinite(parsedAmount) || parsedAmount < 0)) {
      setError(feedback('amountInvalid'))
      return
    }
    if (isOffline()) {
      setError(feedback('offlineWrite'))
      return
    }
    const body = {
      name: trimmed,
      location,
      amount: parsedAmount,
      unit: unit.trim() || null,
      expires_on: expiresOn || null,
      date_kind: dateKind,
      category: category || null,
      purchased_on: purchasedOn || null,
      opened_on: openedOn || null,
    }
    if (mode === 'add') {
      if (!context) { setError(feedback('manualIntakeContextFailed')); return }
      if (!createAttempt.current) {
        try { createAttempt.current = makeInventoryIntakeIntent(body, context) }
        catch { setError(feedback('manualIntakeInvalid')); return }
      }
      mutationRef.current = true
      setSaving(true)
      setError(null)
      try {
        const wasUncertain = uncertain
        const result = await sendIntake(createAttempt.current)
        if (result.kind === 'refused' && result.accessChanged) onVerifyAccess?.()
        if (result.kind === 'confirmed') {
          createAttempt.current = null
          setUncertain(false)
          await navigation.releaseBeforeNavigation()
          onDone(feedback('addedName', { name: trimmed }))
        } else if (result.kind === 'removed') {
          createAttempt.current = null
          setUncertain(false)
          setError(feedback('manualIntakeRemoved'))
          await navigation.releaseBeforeNavigation()
        } else if (result.kind === 'unknown' || wasUncertain) {
          setUncertain(true)
          setError(feedback('manualIntakeUnknown'))
        } else {
          createAttempt.current = null
          setError(feedback('manualIntakeRefused'))
          await navigation.releaseBeforeNavigation()
        }
      } finally {
        mutationRef.current = false
        setSaving(false)
      }
      return
    }
    mutationRef.current = true
    setSaving(true)
    setError(null)
    try {
      if (!initial) return
      const err = await onChangeStock({ kind: 'edit', item_id: initial.id, expected_version: initial.updated_at, changes: body }, trimmed)
      if (err) setError(err)
    } catch {
      setError(feedback('stockChangeUnknown'))
    } finally {
      mutationRef.current = false
      setSaving(false)
    }
  }

  const adjust = async (kind: AdjustKind) => {
    if (!initial || mutationRef.current || suspended) return
    let usedAmount: number | null = null
    if (kind === 'consume' && used.trim() !== '') {
      usedAmount = Number(used)
      if (!Number.isFinite(usedAmount) || usedAmount <= 0) {
        setError(feedback('usedInvalid'))
        return
      }
    }
    mutationRef.current = true
    setSaving(true)
    setError(null)
    try {
      const err = await onAdjust({ id: initial.id, name: initial.name, unit: initial.unit, version: initial.updated_at }, kind, usedAmount)
      if (err) setError(err)
    } catch {
      setError(feedback('saveNetwork'))
    } finally {
      mutationRef.current = false
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!initial || mutationRef.current || suspended || !showRemove) return
    if (isOffline()) {
      setError(feedback('offlineWrite'))
      return
    }
    mutationRef.current = true
    setSaving(true)
    setError(null)
    try {
      const err = await onChangeStock({ kind: 'remove', item_id: initial.id, expected_version: initial.updated_at }, initial.name)
      if (err) setError(err)
    } catch {
      setError(feedback('stockChangeUnknown'))
    } finally {
      mutationRef.current = false
      setSaving(false)
    }
  }

  const closeRemove = () => {
    if (mutationRef.current) return
    setShowRemove(false)
    setError(null)
  }

  const tile = (active: boolean) =>
    cn(
      'relative min-h-[44px] flex items-center justify-center rounded-xl border px-2 text-subhead text-center cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--accent)] has-[:focus-visible]:ring-offset-2',
      active
        ? 'border-[var(--accent)] bg-[var(--accent-tint)] text-[var(--accent-text)] font-semibold'
        : 'border-[var(--surface-separator)] text-label-primary',
    )
  // Covers the whole tile, border included, so the hit target is >= 44px.
  const tileInput = 'absolute -left-px -top-px h-[calc(100%+2px)] w-[calc(100%+2px)] cursor-pointer opacity-0'

  return (
    <Dialog
      open={!suspended}
      variant="form"
      testId="inventory-modal"
      title={mode === 'add' ? copy('addItem') : copy('editName', { name: initial?.name ?? copy('itemFallback') })}
      closeLabel={copy('close')}
      initialFocusRef={nameRef}
      onClose={locked ? undefined : guardedClose}
      footer={
        <div className="flex gap-2">
          {mode === 'edit' && (
            <button
              type="button"
              onClick={() => {
                if (!mutationRef.current) {
                  setError(null)
                  setShowRemove(true)
                }
              }}
              className="btn-destructive flex-1 min-h-[44px]"
              disabled={saving}
            >
              {copy('remove')}
            </button>
          )}
          <button type="submit" form={titleId} className="btn-tinted flex-1 min-h-[44px]" disabled={saving}>
            {copy(saving ? 'saving' : uncertain ? 'intakeRetry' : 'save')}
          </button>
        </div>
      }
    >
      {(initial?.barcode || initial?.package_size) && <details className="rounded-xl bg-[var(--surface-fill)] p-3">
        <summary className="min-h-[44px] cursor-pointer py-2">{copy('productDetails')}</summary>
        {initial.barcode && <p className="text-footnote break-all">{copy('productCode')}: {initial.barcode}</p>}
        {initial.product_brand && <p className="text-subhead">{initial.product_brand}</p>}
        {initial.package_size && <p className="text-subhead">{copy('packageSize')}: {initial.package_size}</p>}
        <p className="text-footnote text-label-secondary">{copy('packageNotStock')}</p>
        {initial.product_source && initial.barcode && <a href={`https://world.openfoodfacts.org/product/${encodeURIComponent(initial.barcode)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center">Open Food Facts · ODbL ↗</a>}
      </details>}
      {mode === 'edit' && initial && (
        <div className="rounded-xl border border-[var(--surface-separator)] p-3 space-y-3" data-testid="adjust-panel">
          <p className="text-subhead font-semibold text-label-primary">{copy('usedOrThrew')}</p>
          {initial.amount !== null && (
            <div>
              <label htmlFor={`${titleId}-used`} className="text-subhead text-label-secondary mb-1 block">
                {copy('howMuch')}
                <span className="text-label-tertiary">{copy('emptyAll')}</span>
              </label>
              <input
                id={`${titleId}-used`}
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={used}
                disabled={saving}
                onChange={(e) => setUsed(e.target.value)}
                placeholder={copy('allAmount', { amount: amountText(initial) ?? '' }).trim()}
                className="w-full input-apple"
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className="btn-tinted min-h-[44px]"
              onClick={() => adjust('consume')}
              disabled={saving}
            >
              <Utensils className="w-4 h-4" aria-hidden="true" />
              <span>{copy('usedIt')}</span>
            </button>
            <button
              type="button"
              className="btn-ghost min-h-[44px]"
              onClick={() => adjust('discard')}
              disabled={saving}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              <span>{copy('throwAway')}</span>
            </button>
            {onRestock && <button type="button" className="btn-plain min-h-[44px]" disabled={locked || suspended} onClick={() => { if (!mutationRef.current) onRestock(); }}>{copy('restock')}</button>}
          </div>
        </div>
      )}

      <form id={titleId} onSubmit={submit} className="space-y-4" noValidate>
        <fieldset disabled={locked} className="space-y-4">
          {mode === 'add' && <FoodDescriptionDraft enabled={!locked && !suspended} contextKey={`${context?.userId ?? ''}:${context?.familyId ?? ''}`} onApply={(draft) => {
            if (locked || suspended || mutationRef.current) return
            setName(draft.name)
            if (draft.amount !== undefined) { setAmount(String(draft.amount)); setUnit(draft.unit ?? '') }
            if (draft.location) setLocation(draft.location)
            if (draft.expires_on && draft.date_kind) { setExpiresOn(draft.expires_on); setDateKind(draft.date_kind) }
            setError(null)
          }} />}
          <div>
            <label htmlFor={`${titleId}-name`} className="text-subhead text-label-secondary mb-1 block">
              {copy('name')}
            </label>
            <input
              id={`${titleId}-name`}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={200}
              required
              ref={nameRef}
              className="w-full input-apple"
            />
          </div>

          <fieldset>
            <legend className="text-subhead text-label-secondary mb-1">{copy('where')}</legend>
            <div className="grid grid-cols-3 gap-2">
              {INVENTORY_LOCATIONS.map((loc) => (
                <label key={loc} className={tile(location === loc)}>
                  <input
                    type="radio"
                    name={`${titleId}-location`}
                    value={loc}
                    checked={location === loc}
                    onChange={() => setLocation(loc)}
                    className={tileInput}
                  />
                  {copy(loc)}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${titleId}-amount`} className="text-subhead text-label-secondary mb-1 block">
                {copy('amount')} <span className="text-label-tertiary">{copy('optional')}</span>
              </label>
              <input
                id={`${titleId}-amount`}
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full input-apple"
              />
            </div>
            <div>
              <label htmlFor={`${titleId}-unit`} className="text-subhead text-label-secondary mb-1 block">
                {copy('unit')} <span className="text-label-tertiary">{copy('optional')}</span>
              </label>
              <input
                id={`${titleId}-unit`}
                type="text"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                maxLength={32}
                placeholder={copy('unitExample')}
                className="w-full input-apple"
              />
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-subhead text-label-secondary mb-1">
              {copy('packDate')} <span className="text-label-tertiary">{copy('optional')}</span>
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {DATE_KINDS.map((kind) => (
                <label key={kind} className={tile(dateKind === kind)}>
                  <input
                    type="radio"
                    name={`${titleId}-date-kind`}
                    value={kind}
                    checked={dateKind === kind}
                    onChange={() => setDateKind(kind)}
                    className={tileInput}
                  />
                  {copy(kind)}
                </label>
              ))}
            </div>
            <p className="text-footnote text-label-secondary" id={`${titleId}-date-help`}>
              {dateKind === 'use_by' ? copy('useBySafety') : copy('bestBeforeQuality')}
            </p>
            <div className="flex gap-2">
              <label htmlFor={`${titleId}-expires`} className="sr-only">
                {copy('dateLabel', { kind: copy(dateKind) })}
              </label>
              <input
                id={`${titleId}-expires`}
                type="date"
                value={expiresOn}
                onChange={(e) => setExpiresOn(e.target.value)}
                aria-describedby={`${titleId}-date-help`}
                className="flex-1 min-w-0 input-apple"
              />
              {expiresOn && (
                <button
                  type="button"
                  onClick={() => setExpiresOn('')}
                  className="min-h-[44px] px-3 rounded-lg text-subhead text-[var(--accent-text)] active:bg-[var(--surface-fill)]"
                >
                  {copy('clearDate')}
                </button>
              )}
            </div>
          </fieldset>

          <details
            open={showDetails}
            onToggle={(event) => setShowDetails(event.currentTarget.open)}
            className="rounded-xl border border-[var(--surface-separator)] p-3"
          >
            <summary tabIndex={0} className="min-h-11 cursor-pointer py-3 text-subhead font-semibold">
              {copy('moreDetails')}
            </summary>
            <div className="space-y-4 pt-2">
              <div>
                <label htmlFor={`${titleId}-category`} className="text-subhead text-label-secondary mb-1 block">
                  {copy('category')} <span className="text-label-tertiary">{copy('optional')}</span>
                </label>
                <select
                  id={`${titleId}-category`}
                  value={category}
                  onChange={(e) => setCategory(e.target.value as InventoryCategory | '')}
                  className="w-full input-apple min-h-[44px]"
                >
                  <option value="">{copy('noCategory')}</option>
                  {INVENTORY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {copy(c)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${titleId}-purchased`} className="text-subhead text-label-secondary mb-1 block">
                    {copy('bought')} <span className="text-label-tertiary">{copy('optional')}</span>
                  </label>
                  <input
                    id={`${titleId}-purchased`}
                    type="date"
                    value={purchasedOn}
                    onChange={(e) => setPurchasedOn(e.target.value)}
                    className="w-full min-w-0 input-apple"
                  />
                </div>
                <div>
                  <label htmlFor={`${titleId}-opened`} className="text-subhead text-label-secondary mb-1 block">
                    {copy('opened')} <span className="text-label-tertiary">{copy('optional')}</span>
                  </label>
                  <input
                    id={`${titleId}-opened`}
                    type="date"
                    value={openedOn}
                    onChange={(e) => setOpenedOn(e.target.value)}
                    className="w-full min-w-0 input-apple"
                  />
                </div>
              </div>
            </div>
          </details>
          {error && !showRemove && (
            <p role="alert" className="text-subhead text-[var(--danger-text)]">
              <InventoryText feedback={error} />
            </p>
          )}
        </fieldset>
      </form>
      <Dialog
        open={showRemove && !suspended}
        role="alertdialog"
        title={copy('remove')}
        description={copy('removeConfirm', { name: initial?.name ?? copy('itemFallback') })}
        closeLabel={copy('close')}
        initialFocusRef={keepRef}
        onClose={saving ? undefined : closeRemove}
      >
        {error && (
          <p role="alert" className="mb-4 text-subhead text-[var(--danger-text)]">
            <InventoryText feedback={error} />
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button ref={keepRef} type="button" className="btn-tinted min-h-11" disabled={saving} onClick={closeRemove}>
            {copy('keepItem')}
          </button>
          <button type="button" className="btn-destructive min-h-11" disabled={saving} onClick={() => void remove()}>
            {copy(saving ? 'saving' : 'remove')}
          </button>
        </div>
      </Dialog>
    </Dialog>
  )
}
