'use client'

import * as React from 'react'
import { REWARD_ACTION_OWNER_HEADER, REWARD_SOURCE_GENERATION, type RewardActionOwner } from '@/lib/reward-action-shared'
import { ownedRewardReadMatches, rewardProtocolAcknowledged } from '@/lib/reward-owned-client'
import { usePendingFormNavigationController } from '@/components/layout/pending-form-navigation'
import { useOwnedDraftExit } from '@/components/layout/owned-draft-navigation'
import { requestOwnedJson } from '@/lib/owned-request-http'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Gift } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Glyph } from '@/components/ui/glyph'
import { EmptyState } from '@/components/ui/empty-state'
import { ILLUSTRATIONS } from '@/lib/brand-illustrations'
import { Dialog } from '@/components/ui/dialog'
import { useMaybeToast } from '@/components/ui/toast'
import { createRewardRetryIntent, rewardRetryWithinWindow, sameRewardRetryIntent, type RewardRetryIntent } from '@/lib/reward-retry-intent'
import { IDEMPOTENCY_HEADER } from '@/lib/idempotency-key'
import { useRewardsText } from '@/i18n/rewards'

export interface RewardCard {
  id: string
  sourceGeneration?: string
  name: string
  description: string | null
  icon: string | null
  cost: number
  status: string
  /** False means the reward is retired; legacy payloads without this field stay active. */
  active?: boolean
  claimedById: string | null
  claimedByName: string | null
}

const STATUS_BADGE: Record<string, { key: 'available' | 'claimed' | 'given'; className: string }> = {
  available: { key: 'available', className: 'bg-[var(--success-tint)] text-success-text' },
  claimed: { key: 'claimed', className: 'bg-[var(--warning-tint)] text-warning-text' },
  approved: { key: 'given', className: 'bg-[var(--accent-tint)] text-primary' },
  redeemed: { key: 'given', className: 'bg-[var(--accent-tint)] text-primary' },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Validate the server DTO before treating a 2xx response as confirmed. */
export function parseRewardCard(value: unknown): RewardCard | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const cost = typeof value.cost === 'number' ? value.cost : Number.NaN
  const status = typeof value.status === 'string' ? value.status : ''
  if (!id || !name || !Number.isFinite(cost) || cost < 0 || !status) return null
  const rawActive = value.active ?? value.is_active ?? value.isActive
  const active = typeof rawActive === 'boolean' ? rawActive : true
  return {
    id,
    sourceGeneration: typeof (value.sourceGeneration ?? value.notification_generation) === 'string' && REWARD_SOURCE_GENERATION.test(String(value.sourceGeneration ?? value.notification_generation))
      ? String(value.sourceGeneration ?? value.notification_generation) : undefined,
    name,
    description: stringOrNull(value.description),
    icon: stringOrNull(value.icon),
    cost,
    status,
    active,
    claimedById: stringOrNull(value.claimedById ?? value.claimed_by),
    claimedByName: stringOrNull(value.claimedByName ?? value.claimed_by_name ?? (isRecord(value.claimer) ? value.claimer.name : null)),
  }
}

function rewardFailureMessage(value: unknown, fallback: string, review?: { changed: string; expired: string }) {
  const code = isRecord(value) ? value.code : null
  if (typeof code === 'string' && code.startsWith('REWARD_COMMAND_')) {
    if (code === 'REWARD_COMMAND_SOURCE_CHANGED') return review?.changed ?? fallback
    if (code === 'REWARD_COMMAND_EXPIRED' || code === 'REWARD_COMMAND_TIME_UNCONFIRMED') return review?.expired ?? fallback
    return fallback
  }
  return isRecord(value) && typeof value.error === 'string' && value.error.trim() ? value.error : fallback
}
function uncertainRewardStatus(status: number, body: unknown) {
  // A late access hold can follow a committed transaction. Status alone cannot
  // turn that result into a known refusal or permit a new request key.
  const code = isRecord(body) ? body.code : null
  return status >= 500 || [408, 409, 425, 429].includes(status)
    || code === 'REWARD_ACCESS_CHANGED' || code === 'REWARD_ACCESS_UNCONFIRMED' || (typeof code === 'string' && code.startsWith('REWARD_COMMAND_'))
}

function parseRewardResponse(value: unknown): RewardCard | null {
  return isRecord(value) ? parseRewardCard(value.reward) : null
}

function parseClaimResponse(value: unknown): { reward: RewardCard; xp: number } | null {
  const reward = parseRewardResponse(value)
  const xp = isRecord(value) ? value.xp : null
  if (!reward || typeof xp !== 'number' || !Number.isFinite(xp) || xp < 0) return null
  return { reward, xp }
}

function parseRewardList(value: unknown): RewardCard[] | null {
  if (!isRecord(value) || !Array.isArray(value.rewards)) return null
  const parsed = value.rewards.map(parseRewardCard)
  return parsed.every(Boolean) ? parsed as RewardCard[] : null
}

type Recovery = {
  kind: 'claim' | 'approve'
  reward: RewardCard
  intent: RewardRetryIntent
  message: string
}

/**
 * The parent shelf and the family review list share one canonical reward
 * collection. Confirmed mutations update the local row before refreshing;
 * uncertain mutations keep their idempotency key and offer an explicit retry
 * or read-only status check.
 */
type RewardsBoardProps = {
  rewards: RewardCard[]
  ownedActions?: { owner: RewardActionOwner | null }
  notificationFocus?: { target: RewardCard | null }
  userXp: number
  isParent: boolean
  currentUserId: string
  familyId?: string
  viewerRole?: string
  sessionGeneration?: number
  /** Effective server-side role + feature permission. */
  canViewAnalytics: boolean
  pageInfo?: { older: boolean; nextCursor: string | null }
}

export default function RewardsBoard(props: RewardsBoardProps) {
  // A new owner never renders a prior owner's local rows, notes or recoveries.
  const scope = JSON.stringify([props.currentUserId, props.familyId, props.viewerRole, props.isParent, props.sessionGeneration])
  return <RewardsBoardContent key={scope} {...props} />
}

function RewardsBoardContent({ rewards, ownedActions, notificationFocus, userXp, isParent, currentUserId, canViewAnalytics, pageInfo }: RewardsBoardProps) {
  const router = useRouter()
  const { addToast } = useMaybeToast()
  const rewardsText = useRewardsText()
  // Once owned actions are selected they stay selected; only handlers read it.
  const ownedSelected = React.useRef(ownedActions !== undefined)
  React.useLayoutEffect(() => { if (ownedActions !== undefined) ownedSelected.current = true }, [ownedActions])
  // Server props replace the local copies when they change (previous-value pattern).
  const [localRewards, setLocalRewards] = React.useState(rewards)
  const [shownRewards, setShownRewards] = React.useState(rewards)
  if (shownRewards !== rewards) { setShownRewards(rewards); setLocalRewards(rewards) }
  const focusTarget = notificationFocus?.target ?? null
  const [focusedReward, setFocusedReward] = React.useState(focusTarget)
  const [shownFocusTarget, setShownFocusTarget] = React.useState(focusTarget)
  if (shownFocusTarget !== focusTarget) { setShownFocusTarget(focusTarget); setFocusedReward(focusTarget) }
  const focusRef = React.useRef<HTMLElement>(null)
  React.useEffect(() => { if (notificationFocus !== undefined) focusRef.current?.focus() }, [notificationFocus?.target?.id])
  const [localXp, setLocalXp] = React.useState(userXp)
  const [shownXp, setShownXp] = React.useState(userXp)
  if (shownXp !== userXp) { setShownXp(userXp); setLocalXp(userXp) }
  const [confirming, setConfirming] = React.useState<RewardCard | null>(null)
  const [claiming, setClaiming] = React.useState(false)
  const [claimError, setClaimError] = React.useState<string | null>(null)
  const [approving, setApproving] = React.useState<string | null>(null)
  const [recoveries, setRecoveries] = React.useState<Recovery[]>([])
  const claimKeys = React.useRef(new Map<string, RewardRetryIntent>())
  const approveKeys = React.useRef(new Map<string, RewardRetryIntent>())
  const uncertainRequests = React.useRef(new Set<string>())
  const [pending, setPending] = React.useState(false)
  const [checking, setChecking] = React.useState(false)
  const [accessHeld, setAccessHeld] = React.useState(false)
  const active = React.useRef(true)
  const workEpoch = React.useRef(0)
  const workBusy = React.useRef(false)
  const requests = React.useRef(new Set<AbortController>())
  React.useEffect(() => {
    active.current = true
    return () => { active.current = false; workEpoch.current++; workBusy.current = false; requests.current.forEach(request => request.abort()) }
  }, [])
  const navigation = usePendingFormNavigationController(pending)
  useOwnedDraftExit(pending, async () => false, navigation.releaseBeforeNavigation)
  const beginWork = () => {
    workBusy.current = true; setPending(true)
    return ++workEpoch.current
  }
  const currentWork = (epoch: number) => active.current && workEpoch.current === epoch
  const finishWork = (epoch: number) => {
    if (!currentWork(epoch)) return
    workBusy.current = false; setPending(false); setChecking(false)
  }
  const foreground = async (url: string, init: RequestInit) => {
    const controller = new AbortController(); requests.current.add(controller)
    try { return await requestOwnedJson(url, { ...init, signal: controller.signal }, 256 * 1024) }
    finally { requests.current.delete(controller) }
  }
  const holdAccess = (status: number, body: unknown) => {
    if ([401, 403].includes(status) || (isRecord(body) && ['REWARD_ACCESS_CHANGED', 'REWARD_ACCESS_UNCONFIRMED', 'REWARD_COMMAND_OWNER_CHANGED'].includes(String(body.code)))) setAccessHeld(true)
  }

  // A focused record is presented once, independent of the current page cap.
  const pageRewards = localRewards.filter(row => row.id !== focusedReward?.id)
  const claimable = pageRewards.filter((reward) => reward.status === 'available' && reward.active !== false)
  const pendingReview = pageRewards.filter((reward) => reward.status === 'claimed')
  // Retired rewards remain visible in the family history, but cannot re-enter
  // the claim shelf. This keeps past choices auditable without offering stale
  // actions.
  const familyRewards = pageRewards.filter((reward) =>
    (reward.status === 'available' && reward.active === false) ||
    !['available', 'claimed'].includes(reward.status),
  )

  const pointsUnit = (count: number) => rewardsText(count === 1 ? 'point' : 'points')

  const getIntent = (map: React.MutableRefObject<Map<string, RewardRetryIntent>>, reward: RewardCard, kind: Recovery['kind']) => {
    const id = reward.id
    const existing = map.current.get(id)
    if (existing) return existing.rewardId === id && existing.kind === kind && (!ownedSelected.current || existing.command) ? existing : null
    try {
      const owner = ownedActions?.owner
      if (ownedSelected.current && (!owner || !reward.sourceGeneration)) return null
      const created = createRewardRetryIntent(id, kind, Date.now(), ownedSelected.current && owner && reward.sourceGeneration ? {
        owner, sourceGeneration: reward.sourceGeneration, ...(kind === 'claim' ? { expectedCost: reward.cost } : { expectedClaimantId: reward.claimedById }),
      } : undefined)
      map.current.set(id, created)
      return created
    } catch { return null }
  }

  const applyReward = (next: RewardCard) => {
    setFocusedReward(current => current?.id === next.id ? next : current)
    setLocalRewards((current) => current.map((reward) => reward.id === next.id ? next : reward))
  }

  const recoveryFor = (kind: Recovery['kind'], rewardId: string) =>
    recoveries.find((item) => item.kind === kind && item.reward.id === rewardId) ?? null

  const putRecovery = (next: Recovery) => {
    // Synchronous evidence survives a same-tick retry before React state commits.
    uncertainRequests.current.add(`${next.kind}:${next.reward.id}`)
    setRecoveries((current) => [
      ...current.filter((item) => !(item.kind === next.kind && item.reward.id === next.reward.id)),
      next,
    ])
  }

  const clearRecovery = (kind: Recovery['kind'], rewardId: string) => {
    uncertainRequests.current.delete(`${kind}:${rewardId}`)
    setRecoveries((current) => current.filter((item) => !(item.kind === kind && item.reward.id === rewardId)))
  }

  const checkStatus = async (target: Recovery) => {
    if (!active.current || workBusy.current || accessHeld) return
    const epoch = beginWork(); setChecking(true)
    try {
      const owner = target.intent.command?.owner ?? ownedActions?.owner
      if (ownedSelected.current && !owner) throw new Error('Reward owner unavailable')
      const strict = Boolean(target.intent.command || ownedSelected.current)
      const result = await foreground(`${strict ? '/api/rewards/owned' : '/api/rewards'}?rewardId=${encodeURIComponent(target.reward.id)}`, {
        method: 'GET', headers: { Accept: 'application/json', ...(strict && owner ? { [REWARD_ACTION_OWNER_HEADER]: JSON.stringify(owner) } : {}) },
      })
      if (!currentWork(epoch)) return
      if (result.kind === 'reply') holdAccess(result.response.status, result.body)
      if (result.kind === 'unknown' || !result.response.ok) throw new Error('status')
      if (strict && (!owner || !rewardProtocolAcknowledged(result.response) || !ownedRewardReadMatches(result.body, owner, target.reward.id))) throw new Error('Reward owner unavailable')
      const parsed = parseRewardList(result.body)
      const current = parsed?.find((reward) => reward.id === target.reward.id)
      if (!current) throw new Error('status')
      if (target.intent.command && current.sourceGeneration !== target.intent.command.sourceGeneration) {
        putRecovery({ ...target, message: rewardsText('statusUnconfirmed') }); return
      }
      applyReward(current)
      if (target.kind === 'approve') {
        // A GET that still says "claimed" only proves the approval has not
        // become visible yet. Keep the same recovery/key available and avoid
        // telling the parent that the reward was given.
        if (!['approved', 'redeemed'].includes(current.status)) {
          setRecoveries((items) => items.map((item) =>
            item.kind === target.kind && item.reward.id === target.reward.id
              ? { ...item, reward: current }
              : item,
          ))
          return
        }
        approveKeys.current.delete(target.reward.id)
        clearRecovery(target.kind, target.reward.id)
        addToast({ type: 'success', title: rewardsText('givenToast', { name: current.name }) })
        return
      }
      // Resource state is only sufficient to resolve our claim when the actual
      // claimant is this account in a supported terminal lifecycle. Another
      // person's claim or a missing claimant says nothing about our XP outcome.
      if (current.status === 'available') return
      if (current.claimedById !== currentUserId || !['claimed', 'approved', 'redeemed'].includes(current.status)) {
        setRecoveries(items => items.map(item => item.kind === target.kind && item.reward.id === target.reward.id
          ? { ...item, message: rewardsText('statusUnconfirmed') } : item))
        return
      }
      claimKeys.current.delete(target.reward.id)
      clearRecovery(target.kind, target.reward.id)
      setConfirming(null)
      addToast({ type: 'success', title: rewardsText('claimed') })
    } catch {
      if (!currentWork(epoch)) return
      setRecoveries((current) => current.map((item) => item.kind === target.kind && item.reward.id === target.reward.id
        ? { ...item, message: rewardsText('statusError') }
        : item))
    } finally { finishWork(epoch) }
  }

  const claim = async (candidate?: RewardCard) => {
    const reward = candidate ?? confirming
    if (!reward || !active.current || workBusy.current || accessHeld) return
    const intent = getIntent(claimKeys, reward, 'claim')
    if (!intent) { setClaimError(rewardsText('retryUnavailable')); return }
    if (!rewardRetryWithinWindow(intent)) {
      const message = rewardsText('retryExpired'); setClaimError(message)
      putRecovery({ kind: 'claim', reward, intent, message }); return
    }
    const key = intent.key
    const epoch = beginWork()
    setClaiming(true)
    setClaimError(null)
    try {
      const result = await foreground(intent.command ? '/api/rewards/claim/owned' : '/api/rewards/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [IDEMPOTENCY_HEADER]: key },
        body: intent.body,
      })
      if (!currentWork(epoch)) return
      if (result.kind === 'reply') holdAccess(result.response.status, result.body)
      if (result.kind === 'unknown') throw new Error('Reward outcome unknown')
      if (intent.command && !rewardProtocolAcknowledged(result.response)) throw new Error('Reward protocol unavailable')
      const { response, body } = result
      if (intent.command && response.ok && (!isRecord(body) || !isRecord(body.reward) || body.reward.family_id !== intent.command.owner.familyId)) throw new Error('Reward response unavailable')
      if (!response.ok) {
        const message = rewardFailureMessage(body, rewardsText('claimErrorDescription'), { changed: rewardsText('reviewChanged'), expired: rewardsText('retryExpired') })
        setClaimError(message)
        if (uncertainRewardStatus(response.status, body) || uncertainRequests.current.has(`claim:${reward.id}`)) {
          putRecovery({ kind: 'claim', reward, intent, message })
        } else {
          claimKeys.current.delete(reward.id)
        }
        return
      }
      const parsed = parseClaimResponse(body)
      if (!parsed || parsed.reward.id !== reward.id || parsed.reward.status !== 'claimed' || parsed.reward.claimedById !== currentUserId || (intent.command && parsed.reward.sourceGeneration !== intent.command.sourceGeneration)) {
        const message = rewardsText('recoveryTitle')
        setClaimError(message)
        putRecovery({ kind: 'claim', reward, intent, message })
        return
      }
      applyReward(parsed.reward)
      setLocalXp(parsed.xp)
      addToast({ type: 'success', title: rewardsText('claimedToast', { name: reward.name }), message: isParent ? undefined : rewardsText('claimedToastMessage') })
      setConfirming(null)
      claimKeys.current.delete(reward.id)
      clearRecovery('claim', reward.id)
      router.refresh()
    } catch {
      if (!currentWork(epoch)) return
      const message = rewardsText('connectionErrorDescription')
      setClaimError(message)
      putRecovery({ kind: 'claim', reward, intent, message })
    } finally {
      if (currentWork(epoch)) setClaiming(false)
      finishWork(epoch)
    }
  }

  const approve = async (reward: RewardCard) => {
    if (!active.current || workBusy.current || accessHeld) return
    const intent = getIntent(approveKeys, reward, 'approve')
    if (!intent) { addToast({ type: 'error', title: rewardsText('retryUnavailable') }); return }
    if (!rewardRetryWithinWindow(intent)) {
      putRecovery({ kind: 'approve', reward, intent, message: rewardsText('retryExpired') }); return
    }
    const key = intent.key
    const epoch = beginWork()
    setApproving(reward.id)
    try {
      const result = await foreground(intent.command ? '/api/rewards/approve/owned' : '/api/rewards/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [IDEMPOTENCY_HEADER]: key },
        body: intent.body,
      })
      if (!currentWork(epoch)) return
      if (result.kind === 'reply') holdAccess(result.response.status, result.body)
      if (result.kind === 'unknown') throw new Error('Reward outcome unknown')
      if (intent.command && !rewardProtocolAcknowledged(result.response)) throw new Error('Reward protocol unavailable')
      const { response, body } = result
      if (intent.command && response.ok && (!isRecord(body) || !isRecord(body.reward) || body.reward.family_id !== intent.command.owner.familyId)) throw new Error('Reward response unavailable')
      if (!response.ok) {
        const message = rewardFailureMessage(body, rewardsText('claimErrorDescription'), { changed: rewardsText('reviewChanged'), expired: rewardsText('retryExpired') })
        if (uncertainRewardStatus(response.status, body) || uncertainRequests.current.has(`approve:${reward.id}`)) {
          putRecovery({ kind: 'approve', reward, intent, message })
        } else {
          approveKeys.current.delete(reward.id)
          addToast({ type: 'error', title: rewardsText('givenErrorTitle', { name: reward.name }), message })
        }
        return
      }
      const parsed = parseRewardResponse(body)
      if (!parsed || parsed.id !== reward.id || !['approved', 'redeemed'].includes(parsed.status) || (intent.command && parsed.sourceGeneration !== intent.command.sourceGeneration)) {
        putRecovery({ kind: 'approve', reward, intent, message: rewardsText('recoveryTitle') })
        return
      }
      applyReward(parsed)
      addToast({ type: 'success', title: rewardsText('givenToast', { name: reward.name }) })
      approveKeys.current.delete(reward.id)
      clearRecovery('approve', reward.id)
      router.refresh()
    } catch {
      if (!currentWork(epoch)) return
      putRecovery({ kind: 'approve', reward, intent, message: rewardsText('connectionErrorDescription') })
    } finally {
      if (currentWork(epoch)) setApproving(null)
      finishWork(epoch)
    }
  }

  const retryRecovery = async (target: Recovery) => {
    if (!active.current || workBusy.current || accessHeld) return
    const keys = target.kind === 'claim' ? claimKeys : approveKeys
    const existing = keys.current.get(target.reward.id)
    if (target.intent.kind !== target.kind || target.intent.rewardId !== target.reward.id || !rewardRetryWithinWindow(target.intent)) {
      putRecovery({ ...target, message: rewardsText('retryExpired') }); return
    }
    if (existing && !sameRewardRetryIntent(existing, target.intent)) {
      putRecovery({ ...target, message: rewardsText('statusUnconfirmed') })
      return
    }
    keys.current.set(target.reward.id, target.intent)
    if (target.kind === 'claim') {
      setConfirming(target.reward)
      await claim(target.reward)
    } else {
      await approve(target.reward)
    }
  }

  const closeClaim = () => {
    if (workBusy.current) return
    setConfirming(null)
    setClaimError(null)
  }

  const claimChoice = (reward: RewardCard) => {
    const canClaim = localXp >= reward.cost
    return <button type="button" disabled={!canClaim || pending} onClick={() => { setConfirming(recoveryFor('claim', reward.id)?.reward ?? reward); setClaimError(null) }} aria-label={canClaim ? `${rewardsText('claimReward')}: ${reward.name}` : undefined} className={cn('btn-tinted w-full min-h-[44px] py-2.5 text-base font-semibold', canClaim ? 'bg-tint-rewards text-white' : 'bg-muted text-label-tertiary cursor-not-allowed')}>{canClaim ? rewardsText('claimReward') : rewardsText('needMore', { points: reward.cost - localXp, unit: pointsUnit(reward.cost - localXp) })}</button>
  }

  const claimRecovery = confirming ? recoveryFor('claim', confirming.id) : null
  if (accessHeld) return <div role="alert" className="card-apple p-5 space-y-3">
    <p>{rewardsText('accessHeld')}</p>
    <button type="button" className="btn-tinted min-h-[44px]" disabled={pending} onClick={() => window.location.reload()}>{rewardsText('reloadRewards')}</button>
  </div>

  return (
    <div className="space-y-8" aria-busy={pending || undefined}>
      {checking && <p role="status">{rewardsText('checkingStatus')}</p>}
      {notificationFocus !== undefined && <section ref={focusRef} tabIndex={-1} aria-label={rewardsText('focusHeading')}
        data-testid="notification-reward-focus" className="space-y-3 rounded-[var(--radius-xl)] border border-[var(--surface-separator)] p-4 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
        <h2 className="section-header">{rewardsText('focusHeading')}</h2>
        <p className="text-footnote text-label-secondary">{rewardsText(focusedReward ? 'focusDescription' : 'focusUnavailable')}</p>
        {focusedReward && <ul><RewardRow busy={pending} reward={focusedReward} currentUserId={currentUserId} isParent={isParent}
          approving={approving === focusedReward.id} onApprove={() => void approve(focusedReward)} rewardsText={rewardsText}
          recovery={recoveryFor('approve', focusedReward.id)}
          onRetry={() => { const recovery = recoveryFor('approve', focusedReward.id); if (recovery) void retryRecovery(recovery) }}
          onCheckStatus={() => { const recovery = recoveryFor('approve', focusedReward.id); if (recovery) void checkStatus(recovery) }} /></ul>}
        {focusedReward?.status === 'available' && focusedReward.active !== false && claimChoice(focusedReward)}
        <Link href="/dashboard/rewards" className="btn-plain inline-flex min-h-[44px] items-center"
          aria-disabled={pending || recoveries.length > 0}
          onClick={event => { if (workBusy.current || recoveries.length > 0) event.preventDefault() }}>{rewardsText('focusAll')}</Link>
      </section>}
      {isParent && localRewards.length > 0 && (
        <div className="flex justify-end">
          <Link href="/dashboard/rewards/create" aria-disabled={pending} onClick={event => { if (workBusy.current) event.preventDefault() }} className="btn-tinted min-h-[44px] w-full justify-center sm:w-auto">
            {rewardsText('addReward')}
          </Link>
        </div>
      )}
      <section aria-labelledby="rewards-balance-heading" className="card-apple p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <Glyph color="rewards" size="lg"><span className="text-2xl" aria-hidden="true">⭐</span></Glyph>
          <div className="min-w-0">
            <p id="rewards-balance-heading" className="text-subhead text-label-secondary">{rewardsText('yourPoints')}</p>
            <p className="text-title-2 text-label-primary font-bold tabular-nums">{localXp} {pointsUnit(localXp)}</p>
          </div>
        </div>
        {canViewAnalytics && <Link href="/dashboard/analytics" aria-disabled={pending} onClick={event => { if (workBusy.current) event.preventDefault() }} className="inline-flex min-h-[44px] items-center text-subhead text-rewards hover:text-rewards/80 font-medium">{rewardsText('leaderboard')}</Link>}
      </section>

      {claimable.length > 0 && (
        <section aria-labelledby="claimable-rewards-heading">
          <div className="mb-3"><h2 id="claimable-rewards-heading" className="section-header">{rewardsText('claimable')}</h2><p className="text-footnote text-label-secondary">{rewardsText('claimableHint')}</p></div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {claimable.map((reward) => {
              return <article key={reward.id} className="card-apple p-5 flex flex-col gap-4 min-w-0" data-testid="claimable-reward">
                <Glyph color="rewards" size="lg"><span className="text-2xl" aria-hidden="true">{rewardIcon(reward.icon)}</span></Glyph>
                <div className="min-w-0"><h3 className="text-title-3 text-label-primary font-semibold [overflow-wrap:anywhere]">{reward.name}</h3>{reward.description && <p className="text-footnote text-label-secondary mt-1 [overflow-wrap:anywhere]">{reward.description}</p>}<p className="text-subhead text-rewards font-medium mt-2">{reward.cost} {pointsUnit(reward.cost)}</p></div>
                {claimChoice(reward)}
                {recoveryFor('claim', reward.id) && confirming?.id !== reward.id && <RecoveryNotice busy={pending} recovery={recoveryFor('claim', reward.id)!} rewardsText={rewardsText} onRetry={() => void retryRecovery(recoveryFor('claim', reward.id)!)} onCheckStatus={() => void checkStatus(recoveryFor('claim', reward.id)!)} />}
              </article>
            })}
          </div>
        </section>
      )}

      {pendingReview.length > 0 && <section aria-labelledby="pending-rewards-heading" className="space-y-3"><div><h2 id="pending-rewards-heading" className="section-header">{rewardsText('claimed')}</h2><p className="text-footnote text-label-secondary">{isParent ? rewardsText('reviewHint') : rewardsText('waiting')}</p></div><ul className="space-y-3">{pendingReview.map((reward) => { const recovery = recoveryFor('approve', reward.id); return <RewardRow busy={pending} key={reward.id} reward={reward} currentUserId={currentUserId} isParent={isParent} approving={approving === reward.id} onApprove={() => approve(reward)} rewardsText={rewardsText} recovery={recovery} onRetry={() => recovery && void retryRecovery(recovery)} onCheckStatus={() => recovery ? void checkStatus(recovery) : undefined} /> })}</ul></section>}

      <section aria-labelledby="family-rewards-heading"><div className="mb-3"><h2 id="family-rewards-heading" className="section-header">{rewardsText('allFamily')}</h2></div>{localRewards.length === 0 && !focusedReward ? <EmptyState icon={Gift} glyphColor="rewards" illustration={ILLUSTRATIONS.rewards} headingLevel="h3" title={rewardsText(pageInfo?.older ? 'pageEmpty' : 'noRewards')} description={pageInfo?.older ? rewardsText('pageEmptyHint') : isParent ? rewardsText('createFirst') : rewardsText('askParent')} action={isParent ? <Link href="/dashboard/rewards/create" aria-disabled={pending} onClick={event => { if (workBusy.current) event.preventDefault() }} className="btn-tinted bg-tint-rewards text-white min-h-[44px] px-5 py-2 text-base font-medium">{rewardsText('createReward')}</Link> : undefined} /> : familyRewards.length > 0 ? <ul className="space-y-3">{familyRewards.map((reward) => { const recovery = recoveryFor('approve', reward.id); return <RewardRow busy={pending} key={reward.id} reward={reward} currentUserId={currentUserId} isParent={isParent} approving={approving === reward.id} onApprove={() => approve(reward)} rewardsText={rewardsText} recovery={recovery} onRetry={() => recovery && void retryRecovery(recovery)} onCheckStatus={() => recovery ? void checkStatus(recovery) : undefined} /> })}</ul> : null}</section>

      {recoveries.filter(recovery => recovery.kind === 'claim'
        ? confirming?.id !== recovery.reward.id && !claimable.some(row => row.id === recovery.reward.id)
        : focusedReward?.id !== recovery.reward.id && ![...pendingReview, ...familyRewards].some(row => row.id === recovery.reward.id)
      ).map(recovery => <RecoveryNotice busy={pending} key={`${recovery.kind}:${recovery.reward.id}`} recovery={recovery} rewardsText={rewardsText} onRetry={() => void retryRecovery(recovery)} onCheckStatus={() => void checkStatus(recovery)} />)}

      {pageInfo && (pageInfo.older || pageInfo.nextCursor) && (
        <nav aria-label={rewardsText('pageNavigation')} className="flex flex-wrap items-center gap-3">
          {pageInfo.older && <Link href="/dashboard/rewards" aria-disabled={pending || confirming !== null || recoveries.length > 0} onClick={event => { if (workBusy.current || confirming !== null || recoveries.length > 0) event.preventDefault() }} className="btn-tinted min-h-[44px] aria-disabled:opacity-50">{rewardsText('newestRewards')}</Link>}
          {pageInfo.nextCursor && <Link href={`/dashboard/rewards?cursor=${encodeURIComponent(pageInfo.nextCursor)}`} aria-disabled={pending || confirming !== null || recoveries.length > 0} onClick={event => { if (workBusy.current || confirming !== null || recoveries.length > 0) event.preventDefault() }} className="btn-tinted min-h-[44px] aria-disabled:opacity-50">{rewardsText('olderRewards')}</Link>}
          {(pending || confirming !== null || recoveries.length > 0) && <p role="status" className="text-footnote text-label-secondary">{rewardsText('pageHeld')}</p>}
        </nav>
      )}

      <Dialog open={confirming !== null} onClose={closeClaim} title={confirming ? rewardsText('claimTitle', { name: confirming.name }) : rewardsText('claimReward')} description={confirming ? rewardsText('claimDescription', { cost: confirming.cost, costUnit: pointsUnit(confirming.cost), balance: localXp, balanceUnit: pointsUnit(localXp), suffix: isParent ? '' : rewardsText('parentWillGive') }) : undefined} testId="claim-reward-dialog">
        {claimError && <p role="alert" className="mb-3 rounded-xl border border-[var(--danger-tint)] bg-[var(--danger-tint)] px-4 py-3 text-subhead text-[var(--danger-text)]">{claimError}</p>}
        {claimRecovery && <RecoveryNotice busy={pending} recovery={claimRecovery} rewardsText={rewardsText} onRetry={() => void retryRecovery(claimRecovery)} onCheckStatus={() => void checkStatus(claimRecovery)} />}
        <div className="flex flex-wrap justify-end gap-2"><button type="button" onClick={closeClaim} disabled={pending} className="btn-plain min-h-[44px]">{rewardsText('cancel')}</button><button type="button" onClick={() => void claim()} disabled={pending || Boolean(claimRecovery)} className="btn-filled min-h-[44px]">{claiming ? rewardsText('claiming') : rewardsText('claim')}</button></div>
      </Dialog>
    </div>
  )
}

function RewardRow({ busy = false, reward, currentUserId, isParent, approving, onApprove, rewardsText, recovery, onRetry, onCheckStatus }: { busy?: boolean; reward: RewardCard; currentUserId: string; isParent: boolean; approving: boolean; onApprove: () => void; rewardsText: (key: string, params?: Record<string, string | number>) => string; recovery: Recovery | null; onRetry: () => void; onCheckStatus: () => void }) {
  const badge = reward.active === false && reward.status === 'available'
    ? { key: 'inactive', className: 'bg-muted text-label-secondary' }
    : STATUS_BADGE[reward.status] ?? { key: 'available' as const, className: 'bg-muted text-muted-foreground' }
  const claimedByMe = reward.claimedById === currentUserId
  const claimer = claimedByMe ? 'you' : reward.claimedByName
  return <li className="card-apple p-4 flex flex-wrap items-center gap-4" data-testid="family-reward"><Glyph color="rewards" size="md"><span className="text-lg" aria-hidden="true">{rewardIcon(reward.icon)}</span></Glyph><div className="flex-1 min-w-0"><p className="text-body text-label-primary font-medium [overflow-wrap:anywhere]">{reward.name}</p><p className="text-footnote text-label-secondary [overflow-wrap:anywhere]">{reward.cost} {reward.cost === 1 ? rewardsText('point') : rewardsText('points')}{reward.status === 'claimed' && claimer ? ` · ${rewardsText('claimedBy', { name: claimer })}` : ''}{reward.status === 'claimed' && claimedByMe && !isParent ? ` · ${rewardsText('waiting')}` : ''}</p></div>{reward.status === 'claimed' ? <div className="flex w-full items-center gap-4 sm:contents"><span className={cn('text-caption-1 px-2.5 py-1 rounded-full font-medium', badge.className)}>{rewardsText(badge.key)}</span>{isParent && <button type="button" onClick={onApprove} disabled={approving || busy || Boolean(recovery)} className="btn-filled min-h-[44px]" aria-label={approving ? undefined : rewardsText('markGivenAria', { name: reward.name })}>{approving ? rewardsText('saving') : rewardsText('markGiven')}</button>}</div> : <span className={cn('text-caption-1 px-2.5 py-1 rounded-full font-medium', badge.className)}>{rewardsText(badge.key)}</span>}{recovery && <RecoveryNotice busy={busy} recovery={recovery} rewardsText={rewardsText} onRetry={onRetry} onCheckStatus={onCheckStatus} />}</li>
}

function RecoveryNotice({ busy = false, recovery, rewardsText, onRetry, onCheckStatus }: { busy?: boolean; recovery: Recovery; rewardsText: (key: string, params?: Record<string, string | number>) => string; onRetry: () => void; onCheckStatus: () => void }) {
  const retryAllowed = rewardRetryWithinWindow(recovery.intent)
  return <div role="status" aria-live="polite" className="w-full rounded-xl border border-[var(--warning-tint)] bg-[var(--warning-tint)]/40 p-3 text-footnote text-label-primary"><p className="font-semibold">{retryAllowed ? recovery.message : rewardsText('retryExpired')}</p><p className="mt-1 text-label-secondary">{rewardsText('recoveryDescription')}</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" className="btn-plain min-h-[44px]" disabled={busy || !retryAllowed} onClick={onRetry}>{rewardsText('tryAgain')}</button><button type="button" className="btn-plain min-h-[44px]" disabled={busy} onClick={onCheckStatus}>{rewardsText('checkStatus')}</button></div></div>
}

function rewardIcon(icon: string | null | undefined): string {
  return icon && /\p{Extended_Pictographic}/u.test(icon) ? icon : '🎁'
}
