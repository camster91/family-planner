"use client";

import * as React from "react";
import { Dialog } from "@/components/ui/dialog";
import type {
  BoardChore,
  BoardMember,
  BoardSubject,
} from "@/app/dashboard/today/today-board-data";
import type {
  BoardActions,
  ActionResult,
} from "@/components/fridge/board-actions";
import { DeviceApiError, type DeviceClient } from "@/lib/device-client";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useCoreTranslation } from "@/i18n/core";
import { useDeviceText, type DeviceText } from "@/i18n/device-management";
import { useTodayBoardText } from "@/i18n/today-board";
import { getDeviceQueue } from "@/lib/device-queue-browser";
import { QueueError, isCheckedOperation } from "@/lib/offline-queue";
import { MEMBER_COLOR_CSS, type MemberColorKey } from "@/lib/member-colors";
import { firstName, sharedBoardNames } from "@/components/fridge/board-model";
import { focusRing } from "./styles";
import { PRODUCT_BRAND } from "@/lib/brand";
import { isDueTodaySomewhere } from "@/lib/chore-today";

/** A picked member is remembered this long after the last tap (memory only). */
export const ACTOR_IDLE_MS = 2 * 60 * 1000;

export interface DeviceActorChoice {
  id: string;
  name: string;
}

/**
 * The tablet's credential-bearing actor is separate from the subject of a
 * chore. Account subjects keep the legacy id; profile subjects are explicit
 * and can never be sent through `actingMemberId`.
 */
export type DeviceSubjectChoice =
  | { kind: "account"; id: string; name: string }
  | { kind: "profile"; memberId: string; name: string };

function subjectForMember(member: BoardMember): BoardSubject {
  if (member.subject) return member.subject;
  return { kind: "account", accountId: member.id, name: member.name };
}

function profileIdForMember(member: BoardMember): string | null {
  const subject = subjectForMember(member);
  return subject.kind === "profile" ? subject.memberId : null;
}

function profileIdForChore(chore: BoardChore | null): string | null {
  if (!chore) return null;
  if (chore.subject?.kind === "profile") return chore.subject.memberId;
  // Keep older DTOs safe during a rolling deploy. This branch is only a
  // profile subject when the server names the field explicitly; it is never
  // inferred from the legacy account assignee id.
  if (
    "assigneeProfileId" in chore &&
    typeof chore.assigneeProfileId === "string"
  )
    return chore.assigneeProfileId;
  return null;
}

function subjectKey(subject: DeviceSubjectChoice): string {
  return subject.kind === "profile"
    ? `profile:${subject.memberId}`
    : `account:${subject.id}`;
}

function writeErrorText(error: unknown, text: DeviceText): string {
  if (error instanceof DeviceApiError) {
    if (error.code === "NETWORK_ERROR")
      return text("actionNetwork", { brand: PRODUCT_BRAND.name });
    if (error.status === 429)
      return text("actionRate");
    if (error.status > 0 && error.status < 500 && error.message)
      return error.message;
  }
  return text("tabletError");
}

/**
 * Tile actions for a paired tablet (#274, SHARED_DEVICE.md §9.2):
 *
 * - a chore assigned to exactly one person (an account assignee, or a
 *   protocol-2 profile subject) is completed for that person on the first tap,
 *   with no picker (owner decision 2026-11-19, O-5). The toast says
 *   "Done for Maya" and offers "Not Maya?", which undoes the completion and,
 *   for an account chore, opens "Who's this?" to complete it for whoever
 *   really did it. The device is still the audited actor (`DeviceAuditEvent`
 *   carries the device id; the activity row names the assignee as subject);
 * - groceries, and any chore without a single known assignee, ask
 *   "Who's this?" (first names and colours from the board, §9.1) and remember
 *   the answer in memory for two minutes after the last tap; the choice is
 *   unverified attribution (O-5) and never grants anything;
 * - a chore tap posts POST /api/device/chores/:id/complete with a fresh
 *   Idempotency-Key; Undo posts the tablet's own short-window
 *   POST /api/device/chores/:id/uncomplete;
 * - a grocery tap queues the explicit state in the device's #162 queue
 *   (PATCH /api/device/lists/items/:id), so it survives a dropped Wi-Fi.
 *
 * Returns no actions (a read-only board) unless the household turned tablet
 * writes on.
 */
export function useDeviceBoardActions({
  client,
  enabled,
  features,
  members,
  memberProtocol = 1,
  afterChange,
}: {
  client: DeviceClient | null;
  enabled: boolean;
  features: { chores: boolean; lists: boolean } | null;
  members: BoardMember[];
  /** Profile subjects are only actionable after the server explicitly opts this tablet into protocol 2. */
  memberProtocol?: 1 | 2;
  afterChange: () => void;
}): {
  actions: BoardActions | undefined;
  actor: DeviceActorChoice | null;
  subject: DeviceSubjectChoice | null;
  forgetActor: () => void;
  picker: React.ReactNode;
} {
  const { t } = useCoreTranslation();
  const todayText = useTodayBoardText();
  const deviceText = useDeviceText();
  // Presentation changes must not recreate the queue ownership set or the
  // active picker resolver. Existing actions read the latest copy at invocation.
  const copyRef = React.useRef({ t, todayText, deviceText });
  const [subject, setSubject] = React.useState<DeviceSubjectChoice | null>(
    null,
  );
  const subjectRef = React.useRef<DeviceSubjectChoice | null>(null);
  const lastTapRef = React.useRef(0);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerMode, setPickerMode] = React.useState<"account" | "profile">(
    "account",
  );
  const [requiredProfileId, setRequiredProfileId] = React.useState<
    string | null
  >(null);
  const resolver = React.useRef<((ok: boolean) => void) | null>(null);
  const afterRef = React.useRef(afterChange);
  React.useLayoutEffect(() => {
    copyRef.current = { t, todayText, deviceText };
    afterRef.current = afterChange;
  });

  const chooseSubject = React.useCallback(
    (next: DeviceSubjectChoice | null) => {
      subjectRef.current = next;
      setSubject(next);
    },
    [],
  );

  // Forget the member after two idle minutes, so the next person is asked again.
  React.useEffect(() => {
    if (!subject) return;
    const id = window.setInterval(() => {
      if (Date.now() - lastTapRef.current >= ACTOR_IDLE_MS) chooseSubject(null);
    }, 5000);
    return () => window.clearInterval(id);
  }, [subject, chooseSubject]);

  const settle = React.useCallback((ok: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    setPickerOpen(false);
    resolve?.(ok);
  }, []);

  // Who each chore was credited to must survive board refreshes: every tap
  // reloads the board, which brings a new `members` array and rebuilds the
  // actions below. Keep these maps outside that memo so the "Done for Maya"
  // toast and Undo still know who the chore was sent for.
  // "Not Maya?" picks a different account for one chore's next completion.
  const overridesRef = React.useRef(new Map<string, DeviceSubjectChoice>());
  // Who each completion on this board was sent for, so Undo matches it.
  const completedAsRef = React.useRef(new Map<string, DeviceSubjectChoice>());
  // Grocery operations this tablet queued, so failures can be reported.
  const mineRef = React.useRef(new Set<string>());
  // A different device credential is a different board: start clean.
  const clientRef = React.useRef(client);
  React.useLayoutEffect(() => {
    if (clientRef.current === client) return;
    clientRef.current = client;
    overridesRef.current = new Map();
    completedAsRef.current = new Map();
    mineRef.current = new Set();
  }, [client]);

  const choresOn = Boolean(enabled && features?.chores);
  const listsOn = Boolean(enabled && features?.lists);

  const actions = React.useMemo<BoardActions | undefined>(() => {
    if (!client || (!choresOn && !listsOn)) return undefined;
    const mine = mineRef.current;
    const membersByProfileId = new Map(
      members
        .map((member) => {
          const profileId = profileIdForMember(member);
          return profileId ? ([profileId, member] as const) : null;
        })
        .filter(
          (entry): entry is readonly [string, BoardMember] => entry !== null,
        ),
    );
    const accountMembers = members.filter(
      (member) => !profileIdForMember(member),
    );
    const accountsById = new Map(accountMembers.map((m) => [m.id, m]));
    const overrides = overridesRef.current;
    const completedAs = completedAsRef.current;

    const accountId = () =>
      subjectRef.current?.kind === "account" ? subjectRef.current.id : "";
    /** The one person a chore belongs to, when the board knows them. */
    const assigneeOf = (chore: BoardChore): DeviceSubjectChoice | null => {
      const profileId = profileIdForChore(chore);
      if (profileId) {
        const profile = membersByProfileId.get(profileId);
        return profile && memberProtocol === 2
          ? { kind: "profile", memberId: profileId, name: profile.name }
          : null;
      }
      const account = chore.assigneeId
        ? accountsById.get(chore.assigneeId)
        : undefined;
      return account
        ? { kind: "account", id: account.id, name: account.name }
        : null;
    };
    const subjectForChore = (chore: BoardChore): DeviceSubjectChoice | null => {
      const override = overrides.get(chore.id);
      if (override) return override;
      if (profileIdForChore(chore)) return assigneeOf(chore);
      const assignee = assigneeOf(chore);
      if (assignee) return assignee;
      const selected = subjectRef.current;
      return selected?.kind === "account" ? selected : null;
    };

    const post = async (
      path: string,
      chore: BoardChore,
      who: DeviceSubjectChoice | null = subjectForChore(chore),
    ): Promise<ActionResult> => {
      const selected = who;
      if (!selected) {
        return {
          ok: false,
          message: copyRef.current.deviceText("chooseChoreMember"),
        };
      }
      try {
        await client.request(path, {
          method: "POST",
          body:
            selected.kind === "profile"
              ? { protocol: 2, selection: { memberId: selected.memberId } }
              : { actingMemberId: selected.id },
          headers: { "Idempotency-Key": newIdempotencyKey() },
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, message: writeErrorText(error, copyRef.current.deviceText) };
      }
    };

    const openPicker = (targetProfileId: string | null) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = (ok) => {
          if (ok) lastTapRef.current = Date.now();
          resolve(ok);
        };
        setPickerMode(targetProfileId ? "profile" : "account");
        setRequiredProfileId(targetProfileId);
        setPickerOpen(true);
      });

    const prepareSubject = (targetProfileId: string | null) => {
      const selected = subjectRef.current;
      const selectionMatches = targetProfileId
        ? memberProtocol === 2 &&
          selected?.kind === "profile" &&
          selected.memberId === targetProfileId
        : selected?.kind === "account";
      if (selectionMatches && Date.now() - lastTapRef.current < ACTOR_IDLE_MS) {
        lastTapRef.current = Date.now();
        return Promise.resolve(true);
      }
      return openPicker(targetProfileId);
    };

    return {
      canTickGroceries: listsOn,
      // Grocery capture and ticks always need an account subject. Keep this
      // independent from chore rendering, which may inspect profile chores.
      prepare: () => prepareSubject(null),
      // One tap for a one-person chore: no picker (owner decision 2026-11-19).
      prepareChore: (chore) =>
        overrides.has(chore.id) || assigneeOf(chore)
          ? Promise.resolve(true)
          : prepareSubject(profileIdForChore(chore)),
      canCompleteChore: (chore) => {
        if (chore.actionAvailability?.state === "paused") return false;
        // Overdue rows are shown but not tickable here: the server takes
        // only chores due today somewhere (O-4).
        if (!isDueTodaySomewhere(chore.dueDay, new Date())) return false;
        const profileId = profileIdForChore(chore);
        if (profileId)
          return (
            choresOn &&
            memberProtocol === 2 &&
            membersByProfileId.has(profileId)
          );
        return choresOn && accountMembers.length > 0;
      },
      completeChore: (chore) => {
        if (chore.actionAvailability?.state === "paused") {
          return Promise.resolve({
            ok: false as const,
            message: copyRef.current.todayText("profileChorePaused"),
          });
        }
        const who = subjectForChore(chore);
        overrides.delete(chore.id);
        if (who) completedAs.set(chore.id, who);
        return post(
          `/api/device/chores/${encodeURIComponent(chore.id)}/complete`,
          chore,
          who,
        );
      },
      undoChore: (chore) => {
        if (chore.actionAvailability?.state === "paused") {
          return Promise.resolve({
            ok: false as const,
            message: copyRef.current.todayText("profileChorePaused"),
          });
        }
        const who = completedAs.get(chore.id) ?? subjectForChore(chore);
        completedAs.delete(chore.id);
        return post(
          `/api/device/chores/${encodeURIComponent(chore.id)}/uncomplete`,
          chore,
          who,
        );
      },
      choreAttribution: (chore) => {
        const who = completedAs.get(chore.id);
        const assignee = assigneeOf(chore);
        // Only a completion the tablet attributed without asking.
        if (!who || !assignee || subjectKey(who) !== subjectKey(assignee))
          return null;
        const name = firstName(assignee.name);
        return {
          title: copyRef.current.deviceText("doneFor", { name }),
          notLabel: copyRef.current.deviceText("notPerson", { name }),
        };
      },
      pickChoreDoer: async (chore) => {
        // A profile chore can only be credited to its own profile (the
        // protocol-2 route refuses any other), so "Not Maya?" only undoes.
        if (profileIdForChore(chore)) return false;
        if (!(await openPicker(null))) return false;
        const picked = subjectRef.current;
        if (picked?.kind !== "account") return false;
        overrides.set(chore.id, picked);
        return true;
      },
      choreDoneNote: () => copyRef.current.deviceText("parentWillCheck"),
      actorLabel: () =>
        subjectRef.current?.kind === "account"
          ? firstName(subjectRef.current.name)
          : null,
      async setGroceryChecked(item, checked) {
        const selected = subjectRef.current;
        if (selected?.kind !== "account") {
          return {
            ok: false,
            message: copyRef.current.deviceText("chooseGroceryAccount"),
          };
        }
        try {
          const op = await getDeviceQueue(client).enqueue(
            "device.list-item.set-checked",
            {
              itemId: item.id,
              checked,
              actingMemberId: accountId(),
            },
          );
          mine.add(op.id);
          return { ok: true };
        } catch (error) {
          if (
            error instanceof QueueError &&
            error.code === "COMPATIBLE_CLIENT_REQUIRED"
          )
            return { ok: false, message: copyRef.current.t("groceries.compatibleClient") };
          if (
            error instanceof QueueError &&
            error.code === "STORAGE_UNAVAILABLE"
          )
            return { ok: false, message: copyRef.current.t("groceries.storageUnavailable") };
          if (error instanceof QueueError && error.code === "QUEUE_FULL") {
            return {
              ok: false,
              message: copyRef.current.deviceText("queuedChangesFull"),
            };
          }
          return { ok: false, message: copyRef.current.deviceText("tabletError") };
        }
      },
      onGroceryFailed(listener) {
        const q = getDeviceQueue(client);
        return q.subscribe((event) => {
          if (event.type !== "change") return;
          for (const op of q.list()) {
            if (!isCheckedOperation(op) || !mine.has(op.id)) continue;
            if (op.state === "failed" || op.state === "conflict") {
              mine.delete(op.id);
              // Ownership/storage uncertainty is recoverable saved intent,
              // never permission to silently discard a tablet action.
              if (
                ![
                  "QUEUE_REVIEW_REQUIRED",
                  "QUEUE_OWNER_CHANGED",
                  "QUEUE_STORAGE_UNCERTAIN",
                ].includes(op.lastError ?? "")
              )
                void q.discard(op.id);
              listener(op.payload.itemId, op.payload.checked);
            }
          }
        });
      },
      afterChange: () => afterRef.current(),
    };
  }, [
    client,
    choresOn,
    listsOn,
    members,
    memberProtocol,
  ]);

  const picker = (
    <WhoIsThisDialog
      open={pickerOpen}
      members={members}
      mode={pickerMode}
      requiredProfileId={requiredProfileId}
      onPick={(m) => {
        chooseSubject(m);
        settle(true);
      }}
      onClose={() => settle(false)}
    />
  );

  const actor = subject?.kind === "account" ? subject : null;
  return {
    actions,
    actor,
    subject,
    forgetActor: () => chooseSubject(null),
    picker,
  };
}

/**
 * "Who's this?" (O-5): big monogram tiles with first names and board colours
 * only (§9.1). Two people with one first name get their last initial.
 */
function WhoIsThisDialog({
  open,
  members,
  mode,
  requiredProfileId,
  onPick,
  onClose,
}: {
  open: boolean;
  members: BoardMember[];
  mode: "account" | "profile";
  requiredProfileId: string | null;
  onPick: (member: DeviceSubjectChoice) => void;
  onClose: () => void;
}) {
  const text = useTodayBoardText();
  const deviceText = useDeviceText();
  const choices = members.filter((member) => {
    const profileId = profileIdForMember(member);
    return mode === "profile"
      ? profileId === requiredProfileId
      : profileId === null;
  });
  // First names only on the shared screen; never a surname (2026-11-19).
  const names = sharedBoardNames(members);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={mode === "profile" ? text("profilePickerTitle") : deviceText("accountPickerTitle")}
      testId="who-is-this"
      description={
        mode === "profile"
          ? text("profilePickerDescription")
          : deviceText("accountPickerDescription")
      }
    >
      <ul
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4"
        aria-label={deviceText("pickerMembers")}
      >
        {choices.map((m) => {
          const name = names.get(m.id) ?? firstName(m.name);
          const color = m.color as MemberColorKey | undefined;
          return (
            <li key={m.id}>
              <button
                type="button"
                data-testid="who-is-this-member"
                onClick={() => {
                  const profileId = profileIdForMember(m);
                  onPick(
                    profileId
                      ? { kind: "profile", memberId: profileId, name: m.name }
                      : { kind: "account", id: m.id, name: m.name },
                  );
                }}
                className={`flex min-h-[128px] w-full flex-col items-center justify-center gap-3 rounded-[var(--radius-lg)] border border-[var(--surface-separator)] bg-[var(--surface-elevated)] px-3 py-4 text-center text-[22px] font-semibold leading-tight text-label-primary active:bg-[var(--surface-fill)] ${focusRing}`}
              >
                {/* Initial on the member's colour; the name below carries the meaning. */}
                <span
                  aria-hidden="true"
                  data-member-color={color}
                  className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-full text-[30px] font-bold ${color ? "text-white" : "bg-[var(--surface-fill)] text-label-primary"}`}
                  style={
                    color ? { backgroundColor: MEMBER_COLOR_CSS[color] } : undefined
                  }
                >
                  {(name.trim()[0] ?? "?").toUpperCase()}
                </span>
                {/* Wraps between words; a single long name may still break. */}
                <span className="w-full min-w-0 hyphens-none [overflow-wrap:break-word] [word-break:normal]">
                  {name}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
