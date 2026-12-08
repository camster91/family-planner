import { D1DeviceManagerRefused } from '@/lib/cloudflare/device-manager'
/**
 * Parent-initiated, confirmed pairing (SHARED_DEVICE.md §5, O-6, O-9).
 *
 * The household always comes from the pairing row (created by a parent's
 * session), never from anything the tablet sends. Codes, claim tokens and the
 * 4 confirmation digits are stored as sha256 only.
 */
import crypto from 'crypto'
import {
  type IssuedDeviceTokens,
} from '@/lib/device-session'
export const PAIRING_TTL_MS = 10 * 60 * 1000
export const MAX_LIVE_CODES = 3
export const MAX_ACTIVE_DEVICES = 5
export const MAX_CONFIRM_ATTEMPTS = 3
/** Expired pairings older than this are pruned when a parent opens the device list. */
export const PAIRING_RETENTION_MS = 24 * 60 * 60 * 1000

// Crockford base32: 0-9 A-Z without I L O U.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/

export function generatePairingCode(): string {
  let code = ''
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
  return code
}

export function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

/** Uppercase, strip spaces/hyphens, O→0, I/L→1. Null when it cannot be a code. */
export function normalisePairingCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 32) return null
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return CODE_PATTERN.test(s) ? s : null
}

export function generateConfirmDigits(): string {
  return String(crypto.randomInt(0, 10000)).padStart(4, '0')
}

export function normaliseLabel(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const label = input.trim().replace(/\s+/g, ' ')
  return label.length >= 1 && label.length <= 40 ? label : null
}

// ---------------------------------------------------------------------------
// Create (parent)

export type CreatePairingResult =
  | { ok: true; pairingId: string; code: string; expiresAt: Date; superseded: string[] }
  | { ok: false; code: 'DEVICE_LIMIT_REACHED' | 'REPLACE_NOT_FOUND' | 'REPLACE_REMOVED' }

/**
 * Create a pairing code. A fourth live, unclaimed code cancels the oldest.
 * Capacity counts active devices plus pending (unexpired, uncancelled,
 * not-yet-issued) pairings, so pending pairings reserve a slot.
 *
 * `replacesDeviceId` ("Replace", §7): an active tablet of the same household
 * that the new one replaces. It is revoked when the new tablet is issued, so
 * it does not count toward capacity while a pending pairing replaces it; a
 * household at the limit can still replace a tablet.
 */
export async function createPairing(
  args: { familyId: string; userId: string; label: string; now: Date; replacesDeviceId?: string | null; generation?: number }
): Promise<CreatePairingResult> {
  if (args.generation === undefined) throw new D1DeviceManagerRefused(401,'UNAUTHORIZED')
  const { createD1Pairing } = await import('@/lib/cloudflare/device-pairing')
  return createD1Pairing({userId:args.userId,familyId:args.familyId,generation:args.generation}, args)
}

// ---------------------------------------------------------------------------
// Claim (tablet, no session)

export type ClaimResult =
  | { ok: true; pairingId: string; familyId: string; claimToken: string; confirmDigits: string; expiresAt: Date }
  | { ok: false }

/**
 * One atomic `updateMany` claims the code. Unknown, expired, used and
 * cancelled codes all fail the same way (uniform error at the route).
 */
export async function claimPairing(
  args: { code: unknown; platform: 'android' | 'web'; appVersion: string | null; now: Date }
): Promise<ClaimResult> {
  const { claimD1Pairing } = await import('@/lib/cloudflare/device-pairing')
  return claimD1Pairing(args)
}

// ---------------------------------------------------------------------------
// Parent view, confirm, cancel

export type ParentPairingStatus = 'waiting' | 'claimed' | 'confirmed' | 'paired' | 'expired' | 'cancelled'

interface PairingStatusRow {
  expires_at: Date
  claimed_at: Date | null
  confirmed_at: Date | null
  cancelled_at: Date | null
  device_id: string | null
}

export function parentPairingStatus(row: PairingStatusRow, now: Date): ParentPairingStatus {
  if (row.device_id) return 'paired'
  if (row.cancelled_at) return 'cancelled'
  if (row.expires_at.getTime() <= now.getTime()) return 'expired'
  if (row.confirmed_at) return 'confirmed'
  if (row.claimed_at) return 'claimed'
  return 'waiting'
}

export const PARENT_PAIRING_SELECT = {
  id: true,
  family_id: true,
  expires_at: true,
  claimed_at: true,
  confirmed_at: true,
  cancelled_at: true,
  device_id: true,
  claim_platform: true,
  claim_app_version: true,
  replaces_device_id: true,
} as const

export type ConfirmResult =
  | { kind: 'not_found' }
  | { kind: 'confirmed'; newly: boolean }
  | { kind: 'cancelled' }
  | { kind: 'expired' }
  | { kind: 'not_claimed' }
  | { kind: 'mismatch'; attemptsLeft: number; cancelledNow: boolean }

export async function confirmPairing(
  args: { pairingId: string; familyId: string; userId: string; digits: string; now: Date; generation?: number }
): Promise<ConfirmResult> {
  if (args.generation === undefined) throw new D1DeviceManagerRefused(401,'UNAUTHORIZED')
  const { confirmD1Pairing } = await import('@/lib/cloudflare/device-pairing')
  return confirmD1Pairing({userId:args.userId,familyId:args.familyId,generation:args.generation},args)
}

export async function cancelPairing(
  args: { pairingId: string; familyId: string; now: Date; userId?:string; generation?:number }
): Promise<{ found: boolean; cancelledNow: boolean }> {
  if (args.generation === undefined || !args.userId) throw new D1DeviceManagerRefused(401,'UNAUTHORIZED')
  const { cancelD1Pairing } = await import('@/lib/cloudflare/device-pairing')
  return cancelD1Pairing({userId:args.userId,familyId:args.familyId,generation:args.generation},args.pairingId,args.now)
}

// ---------------------------------------------------------------------------
// Status and issue (tablet)

export const TABLET_PAIRING_SELECT = {
  id: true,
  family_id: true,
  label: true,
  created_by: true,
  expires_at: true,
  confirmed_at: true,
  confirmed_by: true,
  cancelled_at: true,
  device_id: true,
  claim_platform: true,
  claim_app_version: true,
  replaces_device_id: true,
} as const

export async function findPairingByClaimToken(claimToken: unknown) {
  const { findD1PairingByClaimToken } = await import('@/lib/cloudflare/device-pairing')
  return findD1PairingByClaimToken(claimToken)
}

type TabletPairingRow = NonNullable<Awaited<ReturnType<typeof findPairingByClaimToken>>>

export type IssueResult =
  | { kind: 'pending' }
  | { kind: 'expired' }
  | { kind: 'cancelled' }
  | { kind: 'limit' }
  | {
      kind: 'paired'
      device: { id: string; label: string }
      tokens: IssuedDeviceTokens
      /** The tablet this pairing replaced, revoked in the same transaction (audit it). */
      replacedDeviceId: string | null
    }

/**
 * The first status call after confirmation creates the device and its first
 * session. The 5-device limit is re-checked inside the issuing D1 batch (its
 * reads are re-run as checks, src/lib/cloudflare/device-pairing.ts `commit`),
 * so concurrent issues in one household cannot both pass; `device_id` is
 * set once, so a second call cannot mint a second device. A replacing
 * pairing revokes the old tablet (reason 'replaced') inside the same
 * transaction, before the capacity check, so the household never holds more
 * than 5 active tablets and never loses the old one without gaining the new.
 */
export async function issuePairedDevice(row: TabletPairingRow, now: Date, claimToken?:unknown): Promise<IssueResult> {
  // Decide on the row the caller read (and audits with), on both backends: a
  // confirmation that lands after that read is picked up by the next poll.
  if (row.device_id) return { kind: 'expired' }
  if (row.cancelled_at) return { kind: 'cancelled' }
  if (row.expires_at.getTime() <= now.getTime()) return { kind: 'expired' }
  if (!row.confirmed_at) return { kind: 'pending' }
  const { issueD1PairedDevice } = await import('@/lib/cloudflare/device-pairing')
  return issueD1PairedDevice(claimToken,now)
}
