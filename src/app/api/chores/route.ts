import { deleteD1Chore, D1ChoreDeleteReceiptError } from '@/lib/cloudflare/chore-delete'
import { withChoreReads, type ChoreReadDb } from "@/lib/chore-read-scope";
import { readCanonicalChoreDetail } from "@/lib/chore-detail-read";
import { hydrateChoreProfileMembers, type ProfileHydrated } from "@/lib/chore-profile-read";
import { assistantSourceGuard, AssistantSourceRefused } from '@/lib/assistant-source-proof'
import { assistantDeleteTargetGuard } from '@/lib/assistant-delete-target'
import { idempotencyError, readIdempotencyKey } from '@/lib/idempotency'
import {
  hiddenRoutineOccurrenceIds,
  scheduledOnceRoutineOccurrenceIds,
} from "@/lib/routine-occurrence-policy";
import { RoutineScheduleLegacyWriteError } from "@/lib/routine-schedule-legacy";
import { choreJson } from "@/lib/chore-json";
import { readVisibleChoreRows } from "@/lib/chore-visible-read";
import { withRouteTelemetry } from '@/lib/route-telemetry'
import { NextRequest } from 'next/server'
import { authenticateWithFamily } from '@/lib/api-auth'
import { deleteChoreSchema, updateChoreSchema } from '@/lib/validations'
import { isGamificationOn, omitChorePoints } from '@/lib/gamification-visibility'
import { apiError, logRouteError } from '@/lib/api-error'
import {
  CHORE_UNPAGED_MAX,
  afterChoreCursor,
  choreOrderBy,
  encodeChoreCursor,
  parseChoreDateRange,
  parseChorePaging,
} from '@/lib/chore-paging'
import { getRequestId } from '@/lib/request-id'
import { profileChoreActionAvailability, profileChoreLegacyWriteRefusal, profileChoreReadRefusal, readChoreSubject } from '@/lib/chore-profile'

export const dynamic = 'force-dynamic'

// GET - List chores for the user's family.
// Opt-in paging (O-19): `?limit=1..200[&cursor=][&order=asc|desc]` returns
// `{ chores, nextCursor }` ordered by due date then id (`desc`: newest first;
// default `asc`). Without `limit` the response shape is unchanged
// (installed Android builds): chores ordered by due date, no `nextCursor`, but
// capped at the latest CHORE_UNPAGED_MAX by due date.
// Optional `from` / `to` (`YYYY-MM-DD`, inclusive) filter on the due date.
// `?id=<id>` returns `{ chore, template, rotation }` for one chore of the
// household (`template`: `{ id, frequency, rotation_member_ids }` of its
// series' template when the chore is a generated copy, else null; `rotation`:
// the series' take-turns order, O-39, or null), or 404.
export const GET = withRouteTelemetry('/api/chores', handleGET)

async function handleGET(request: NextRequest) {
  return withChoreReads(db => handleReadGET(request, db));
}
async function handleReadGET(request: NextRequest, db: ChoreReadDb) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    const respond = async (body: unknown, init?: ResponseInit) => {
      const { renewD1ChoreReadOwner } = await import('@/lib/cloudflare/chore-read-owner')
      if (!await renewD1ChoreReadOwner({ userId: auth.user.id, familyId: auth.user.family_id, role: auth.user.role, generation: auth.payload.tv ?? 0 })) return choreJson({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
      return choreJson(body, { ...init, headers: { 'Cache-Control': 'private, no-store', ...init?.headers } })
    }
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (id !== null) return readCanonicalChoreDetail(id, auth.user.family_id, request)

    const status = searchParams.get('status')
    const assigned_to = searchParams.get('assigned_to')
    const paging = parseChorePaging(searchParams)
    if (!paging.ok) return apiError(400, 'INVALID_QUERY', paging.error, { requestId: getRequestId(request) })
    const range = parseChoreDateRange(searchParams)
    if (!range.ok) return apiError(400, 'INVALID_QUERY', range.error, { requestId: getRequestId(request) })

    const where: Record<string, unknown> = { family_id: auth.user.family_id }
    if (status) where.status = status
    if (assigned_to) where.assigned_to = assigned_to
    if (range.from || range.toExclusive) {
      where.due_date = {
        ...(range.from ? { gte: range.from } : {}),
        ...(range.toExclusive ? { lt: range.toExclusive } : {}),
      }
    }
    if (paging.paged && paging.cursor) where.AND = [afterChoreCursor(paging.cursor, paging.order)]

    const include = {
      assignee: { select: { id: true, name: true, avatar_url: true, family_id: true } },
      creator: { select: { id: true, name: true, family_id: true } },
    }
    const order = paging.paged ? paging.order : 'desc'
    const take = paging.paged ? paging.limit + 1 : CHORE_UNPAGED_MAX
    // History bypasses the open-occurrence policy. Other reads fill the visible
    // cap through bounded candidate+metadata batches, including undated ranges.
    const candidates = status === 'completed' || status === 'verified'
      ? await db.chore.findMany({
          where, include, orderBy: choreOrderBy(order), take,
        })
      : await readVisibleChoreRows({
          take,
          order,
          read: (after, batchSize) => db.chore.findMany({
            where: after ? { AND: [where, afterChoreCursor(after, order)] } : where,
            include,
            orderBy: choreOrderBy(order),
            take: batchSize,
          }),
          hidden: (ids) => hiddenRoutineOccurrenceIds(auth.user.family_id, { ids }),
        })
    // Installed unpaged clients still receive latest-visible rows oldest first.
    const rows = paging.paged ? candidates : candidates.reverse()

    const hasMore = paging.paged && rows.length > paging.limit
    const chores = hasMore ? rows.slice(0, paging.limit) : rows
    const page = paging.paged
      ? { nextCursor: hasMore ? encodeChoreCursor(chores[chores.length - 1]) : null }
      : {}

    const profileRead = profileChoreReadRefusal(request)
    const hasProfileRows = chores.some((row) => row.assigned_to === null && row.assigned_member_id != null)
    const rowsWithProfileMembers: ProfileHydrated<(typeof chores)[number]>[] = chores.some((row) => row.assigned_member_id != null)
      ? await hydrateChoreProfileMembers(auth.user.family_id, chores)
      : chores.map((row) => ({ ...row, assigneeMember: undefined }))
    if (hasProfileRows && profileRead) return respond(profileRead.body, { status: profileRead.status, headers: { 'Cache-Control': 'private, no-store' } })
    if (hasProfileRows && rowsWithProfileMembers.some((row) => row.assigned_to === null && row.assigned_member_id != null && !readChoreSubject(row, auth.user.family_id))) {
      return respond(profileChoreLegacyWriteRefusal(), { status: 409, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const scheduledOnceIds = await scheduledOnceRoutineOccurrenceIds(
      auth.user.family_id,
      rowsWithProfileMembers.filter((row) => row.assigned_to === null && row.assigned_member_id != null).map((row) => row.id),
    )
    const exposedChores = rowsWithProfileMembers.map((row) => {
      const { assigneeMember: _member, ...stored } = row
      const safe = { ...stored,
        assignee: row.assignee?.family_id === auth.user.family_id ? row.assignee : null,
        creator: row.creator?.family_id === auth.user.family_id ? { id: row.creator.id, name: row.creator.name } : null,
      }
      if (row.assigned_to === null && row.assigned_member_id != null) {
        const subject = readChoreSubject(row, auth.user.family_id)
        if (!subject) return safe
        const actionAvailability = profileChoreActionAvailability(row, scheduledOnceIds.has(row.id) ? "scheduled-once" : "legacy")
        return { ...safe, subject, ...(actionAvailability ? { actionAvailability } : {}) }
      }
      return safe
    })

    // Points & streaks off for this family (#248): the chore's points value is
    // not sent. It is still stored, and verify still awards XP from it.
    if (!(await isGamificationOn(auth.user.family_id))) {
      return respond({ chores: exposedChores.map(omitChorePoints), ...page })
    }

    return respond({ chores: exposedChores, ...page })
  } catch (error) {
    logRouteError('GET /api/chores', error, getRequestId(request))
    return choreJson({ error: 'Internal server error' }, { status: 500 })
  }
}

/** `GET /api/chores?id=`: one chore of the caller's household (another household's reads as missing). */

// PATCH - Update a chore (family-scoped, parent or assignee). Details only:
// `updateChoreSchema` drops `status` and the verify fields, so status changes
// only through the shared helpers (`transitionD1AccountChore` behind /api/chores/complete,
// the same `transitionD1AccountChore` undo behind /uncomplete and the verify reject; route
// inventory F-6, #289; pinned by __tests__/status-single-path.test.ts).
export async function PATCH(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request)
    if (error) return error

    let body: any
    try {
      body = await request.json()
    } catch {
      return choreJson({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = updateChoreSchema.safeParse(body)
    if (!parsed.success) {
      return choreJson({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { updateD1Chore } = await import('@/lib/cloudflare/chore-update')
    const result = await updateD1Chore({userId:auth.user.id,familyId:auth.user.family_id,role:auth.user.role,generation:auth.payload.tv??0},parsed.data)
    return choreJson(result.body,{status:result.status})
    // due_date is a date-only value (UTC midnight). Accept `YYYY-MM-DD` or a
    // timestamp, but always store the UTC calendar day, never a time of day.
    // Fields a non-parent assignee must not change (#185).
    //
    // The assignee may edit their own chore, but `points` decides how much XP
    // verify awards and `assigned_to` decides who receives it. Letting a child
    // set either meant they could inflate points before verification, or point
    // the chore at any user id they could guess. Both are privilege boundaries,
    // not cosmetic edits. `difficulty` feeds the XP multiplier the same way,
    // so it is parent-only too.
    // `rotation` (take turns, O-39) decides who gets every future copy, so it
    // is parent-only like `assigned_to`.
    // A new assignee must be a member of the same family, whatever the caller's
    // role. Without this a parent could accidentally (or a crafted request could
    // deliberately) assign a chore to a user in another household.
    // Everyone taking turns must be in the caller's household (O-39); another
    // household's member reads the same as a missing one.
    // D3 (#102): a new photo must be an upload owned by the caller's family.
    // Re-sending the chore's current value (an edit form posting back what it
    // loaded, including a legacy file with no Upload row) is left unchanged.
    // `frequency` is applied below by `applyFrequencyEditInTx`, which also
    // starts, re-times or stops the recurring series.
    // Picture routines (#272): null clears. Like the title, the assignee may
    // change them; they carry no XP or privilege.
    // One transaction: the edit and any series change (once -> repeating
    // starts a series; a template set to 'once' stops it, O-33) commit together.
    // Lock actor first and renew session/membership after any wait for
    // recurrence expansion or another household write.
    // Take turns (O-39) applies to the whole series, after any frequency
    // change in the same request (so "once -> weekly, take turns" works).
  } catch (error) {
    logRouteError('PATCH /api/chores', error, getRequestId(request))
    return choreJson({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE - Delete one occurrence (family-scoped). A series anchor is a
// protected lifecycle boundary: stopping is the existing parent-only PATCH
// frequency=once flow, so a legacy row delete cannot orphan its copies.
export async function DELETE(request: NextRequest) {
  try {
    const [auth, error] = await authenticateWithFamily(request);
    if (error) return error;

    let body: any;
    try {
      body = await request.json();
    } catch {
      return choreJson({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = deleteChoreSchema.safeParse(body);
    if (!parsed.success) {
      return choreJson({ error: "choreId is required" }, { status: 400 });
    }

    const { key, error: keyError } = readIdempotencyKey(request);
    if (keyError) return keyError;
    const actor = {
      userId: auth.user.id,
      familyId: auth.user.family_id,
      role: auth.user.role,
      generation: auth.payload?.tv ?? 0,
    };
    const kind = "chore_delete" as const;
    const sourceGuard = assistantSourceGuard(request, actor, kind);
    const targetGuard = assistantDeleteTargetGuard(
      request,
      actor,
      kind,
      parsed.data.choreId,
      Boolean(sourceGuard),
    );
    const result = await deleteD1Chore(actor, parsed.data.choreId, key, { sourceGuard, targetGuard })
    return choreJson(result.body, { status: result.status, headers: result.replayed ? { 'Idempotency-Replayed': 'true' } : undefined })
  } catch (error) {
    if (error instanceof D1ChoreDeleteReceiptError) return idempotencyError(error.code);
    if (error instanceof AssistantSourceRefused) return error.response();
    if (error instanceof RoutineScheduleLegacyWriteError)
      return choreJson(
        { error: error.message, code: error.code },
        { status: 409 },
      );
    logRouteError("DELETE /api/chores", error, getRequestId(request));
    return choreJson({ error: "Internal server error" }, { status: 500 });
  }
}
