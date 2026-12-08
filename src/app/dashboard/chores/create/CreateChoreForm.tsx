"use client";
import { FormSheetActions } from "@/components/ui/form-sheet-actions";
import { CHORE_PHOTO_MAX_BYTES, isChorePhotoPath } from "@/lib/chore-photo-contract";
import { requestOwnedJson, runOwnedForeground } from "@/lib/owned-request-http";
import { nextSelectedWeekday } from "@/lib/chore-weekdays";
import { useClientValue, useTodayKey } from "@/components/ui/use-hydrated";
import { parseDateOnly, toDateOnlyLocal } from "@/lib/dates";
import { ChoreFormSection } from "@/components/chores/ChoreFormSection";
import { routineIconLabel } from "@/lib/routine-icons";
import { MonthlyScheduleHint } from "@/components/chores/MonthlyScheduleHint";
import { WeeklyDaysPicker } from "@/components/chores/WeeklyDaysPicker";

import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useId,
  useCallback,
} from "react";
import { useDraftAwareRouter as useRouter } from "@/components/layout/owned-draft-navigation";
import { ArrowLeft, Plus, Camera } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n";
import {
  choreFormMessages,
  localizedChoreRoutineIconLabel,
  type ChoreFormMessage,
} from "@/i18n/chore-forms";
import { useFeatureEnabled } from "@/components/providers/features-provider";
import {
  RoutineFields,
  RoutineIconPicker,
  routineRequestFields,
} from "@/components/chores/RoutineIconPicker";
import { TakeTurnsPicker } from "@/components/chores/TakeTurnsPicker";
import {
  ROUTINE_NAME_MAX,
  ROUTINE_ORDER_MAX,
  normalizeRoutineName,
} from "@/lib/routine-icons";
import { ROTATION_MIN } from "@/lib/chore-rotation-shared";
import {
  usePendingFormNavigation,
  usePendingFormNavigationController,
} from "@/components/layout/pending-form-navigation";
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_TTL_MS, newIdempotencyKey } from "@/lib/idempotency-key";
import { canonicalBodySignature } from "@/lib/request-signature";
import {
  findActiveHouseholdProfile,
  readHouseholdProfilesResponse,
  readApiErrorCode,
  type HouseholdProfile,
} from "@/lib/household-profile-types";
import {
  readProfileChoreCreateSuccess,
} from "@/lib/household-profile-client";
import { useProfileSetupText } from "@/i18n/profile-setup";

import {
  captureChoreDraft,
  parseReviewedChore,
  type CaptureChoreDraft,
} from "@/lib/capture-chore-review";

type Difficulty = "easy" | "medium" | "hard";
type AccountCreateRequest = {
  key: string;
  body: string;
  issuedAt: number;
  owner?: { userId: string; familyId: string };
};
type OriginalRecoveryRequest = {
  action: "chore.create" | "chore.profile.create";
  key: string;
  body: string;
};
const readLocationSearch = () => window.location.search;
type Frequency = "once" | "daily" | "weekly" | "monthly";
type AssignmentTarget =
  { kind: "account"; id: string } | { kind: "profile"; id: string };

const difficultyOptions: {
  value: Difficulty;
  label: ChoreFormMessage;
  description: ChoreFormMessage;
}[] = [
  { value: "easy", label: "easy", description: "easyTime" },
  { value: "medium", label: "medium", description: "mediumTime" },
  { value: "hard", label: "hard", description: "hardTime" },
];

const frequencyOptions: { value: Frequency; label: ChoreFormMessage }[] = [
  { value: "once", label: "once" },
  { value: "daily", label: "daily" },
  { value: "weekly", label: "weekly" },
  { value: "monthly", label: "monthly" },
];

export default function CreateChoreForm({
  inSheet = false,
  onBusyChange,
  onSaveStateChange,
  contextIdentity,
  review,
}: {
  inSheet?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onSaveStateChange?: (state: "editing" | "unknown" | "confirmed") => void;
  contextIdentity?: { userId: string; familyId: string };
  /** Capture review only: no create request, keys or navigation from this form. */
  review?: {
    initial: CaptureChoreDraft;
    onChange: (draft: CaptureChoreDraft) => void;
    onReview: (
      draft: CaptureChoreDraft,
      request: {
        action: "chore.create" | "chore.profile.create";
        body: string;
      },
    ) => void;
    submitLabel: string;
  };
} = {}) {
  const { locale, t } = useTranslation();
  const message = (
    key: ChoreFormMessage,
    params?: Record<string, string | number>,
  ) => t(key, params, choreFormMessages);
  const todayKey = useTodayKey();
  const [title, setTitle] = useState(review?.initial.title ?? "");
  const [description, setDescription] = useState(
    review?.initial.description ?? "",
  );
  const [pointsInput, setPoints] = useState(review?.initial.points ?? "10");
  const points = Number(pointsInput);
  // Points & streaks off (#248): the field is hidden and the default is sent,
  // so XP keeps accruing in the background if the family turns it back on.
  const gamification = useFeatureEnabled("gamification");
  const [assignmentTarget, setAssignmentTarget] = useState<AssignmentTarget>(
    review?.initial.assignment ?? {
      kind: "account",
      id: "",
    },
  );
  const [profileOptions, setProfileOptions] = useState<HouseholdProfile[]>([]);
  const [profileRecurrenceSupported, setProfileRecurrenceSupported] =
    useState(false);
  const [dueDate, setDueDate] = useState(review?.initial.dueDate ?? "");
  const [weeklyStart, setWeeklyStart] = useState(
    review?.initial.weeklyStart ?? "",
  );
  const [difficulty, setDifficulty] = useState<Difficulty>(
    review?.initial.difficulty ?? "medium",
  );
  const [frequency, setFrequency] = useState<Frequency>(
    review?.initial.frequency ?? "once",
  );
  const [weeklyDays, setWeeklyDays] = useState<number[]>(
    review?.initial.weeklyDays ?? [],
  );
  const [loading, setLoading] = useState(false);
  const submitPending = useRef(false);
  const live = useRef(true);
  const submitEpoch = useRef(0);
  const submitController = useRef<AbortController | null>(null);
  const accountRequest = useRef<AccountCreateRequest | null>(null);
  const originalRecoveryRequest = useRef<OriginalRecoveryRequest | null>(null);
  // Handlers read the refs synchronously; render reads these copies (the
  // recovery controls and the retry window).
  const [shownAccountRequest, setShownAccountRequest] = useState<AccountCreateRequest | null>(null);
  const [shownOriginalRecovery, setShownOriginalRecovery] = useState<OriginalRecoveryRequest | null>(null);
  const rememberAccountRequest = (request: AccountCreateRequest | null) => {
    accountRequest.current = request;
    setShownAccountRequest(request);
  };
  const rememberOriginalRecovery = (request: OriginalRecoveryRequest) => {
    originalRecoveryRequest.current = request;
    setShownOriginalRecovery(request);
  };
  const [checkingReceipt, setCheckingReceipt] = useState(false);
  const [receiptFeedback, setReceiptFeedback] = useState<ChoreFormMessage | null>(null);
  const autoReceiptKey = useRef<string | null>(null);
  const [accountSaveState, setAccountSaveState] = useState<"editing" | "unknown" | "confirmed">("editing");
  useEffect(() => { onSaveStateChange?.(accountSaveState); }, [accountSaveState, onSaveStateChange]);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; submitEpoch.current++; submitController.current?.abort(); submitPending.current = false; };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [familyMembers, setFamilyMembers] = useState<
    { id: string; name: string; role: string }[]
  >([]);
  const [targetsAttempt, setTargetsAttempt] = useState(0);
  const [membersState, setMembersState] = useState<"loading" | "ready" | "failed">("loading");
  const [profilesFailed, setProfilesFailed] = useState(false);
  const [profilesUnsupported, setProfilesUnsupported] = useState(false);
  const [profilesLoading, setProfilesLoading] = useState(true);
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const [photoUrl, setPhotoUrl] = useState<string | null>(
    review?.initial.photoUrl ?? null,
  );
  const [photoPreview, setPhotoPreview] = useState<string | null>(
    review?.initial.photoUrl ?? null,
  );
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoError, setPhotoError] = useState<ChoreFormMessage | null>(null);
  const photoEpoch = useRef(0);
  const photoController = useRef<AbortController | null>(null);
  const photoUploadPending = useRef(false);
  useEffect(() => () => { photoEpoch.current++; photoController.current?.abort(); photoUploadPending.current = false; }, []);
  const busy = loading || photoUploading || checkingReceipt;
  const directNavigation = usePendingFormNavigationController(busy && !inSheet);
  const sheetNavigation = usePendingFormNavigation();
  const navigation = inSheet ? sheetNavigation : directNavigation;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  const profileText = useProfileSetupText();
  const profileIdempotencyKey = useRef<{
    key: string;
    signature: string;
    issuedAt: number;
  } | null>(null);
  const profileAmbiguousKeys = useRef(new Map<string, { key: string; issuedAt: number; body: Record<string, unknown> }>());
  const [profileRetryAgeHeld, setProfileRetryAgeHeld] = useState(false);
  const profileDraftRevision = useRef(0);
  const profilePendingRequest = useRef<{
    body: Record<string, unknown>;
    key: string;
    signature: string;
    issuedAt: number;
    draftRevision: number;
  } | null>(null);
  const markProfileDraftEdited = () => {
    profileIdempotencyKey.current = null;
    profilePendingRequest.current = null;
    profileDraftRevision.current += 1;
    setProfileRetryAgeHeld(false);
  };
  const retainProfileRequest = (original?: typeof profilePendingRequest.current) => {
    const pending = original ?? profilePendingRequest.current;
    if (pending) profileAmbiguousKeys.current.set(pending.signature, {
      key: pending.key, issuedAt: pending.issuedAt, body: pending.body,
    });
  };
  const assignedTo =
    assignmentTarget.kind === "account" ? assignmentTarget.id : "";
  const profileTargetId =
    assignmentTarget.kind === "profile" ? assignmentTarget.id : null;
  const profileTargetMissing = Boolean(
    profileTargetId &&
    (profilesLoading || profilesFailed || !findActiveHouseholdProfile(profileOptions, profileTargetId)),
  );
  // Picture routines (#272).
  const [icon, setIcon] = useState<string | null>(review?.initial.icon ?? null);
  const [routine, setRoutine] = useState(review?.initial.routine ?? "");
  const [routineOrder, setRoutineOrder] = useState(
    review?.initial.routineOrder ?? "",
  );
  // Take turns (O-39): repeating chores only.
  const [takeTurns, setTakeTurns] = useState(
    review?.initial.takeTurns ?? false,
  );
  const [rotation, setRotation] = useState<string[]>(
    review?.initial.rotation ?? [],
  );
  // Read by effects and handlers; kept current before any of them run.
  const reviewRef = useRef(review);
  useLayoutEffect(() => {
    reviewRef.current = review;
  });
  const reviewState: CaptureChoreDraft = {
    title,
    description,
    points: pointsInput,
    assignment: assignmentTarget,
    dueDate,
    weeklyStart,
    difficulty,
    frequency,
    weeklyDays,
    photoUrl,
    icon,
    routine,
    routineOrder,
    takeTurns,
    rotation,
  };
  const reviewSignature = JSON.stringify(reviewState);
  const currentDraftSignature = useRef(reviewSignature);
  useLayoutEffect(() => {
    currentDraftSignature.current = reviewSignature;
  });
  const previousReviewSignature = useRef(reviewSignature);
  useEffect(() => {
    if (previousReviewSignature.current === reviewSignature) return;
    previousReviewSignature.current = reviewSignature;
    if (reviewRef.current)
      reviewRef.current.onChange(
        captureChoreDraft.parse(JSON.parse(reviewSignature)),
      );
  }, [reviewSignature]);
  const rotating = frequency !== "once" && takeTurns;
  const missingFields = [
    ...(title.trim() ? [] : [message("fieldTitle")]),
    ...(frequency === "weekly"
      ? weeklyDays.length
        ? []
        : [message("fieldWeekday")]
      : dueDate
        ? []
        : [message(frequency === "once" ? "fieldDueDate" : "fieldStartDate")]),
    ...(rotating
      ? rotation.length < ROTATION_MIN
        ? [message("fieldRotation", { count: ROTATION_MIN })]
        : []
      : assignedTo || profileTargetId
        ? []
        : [message("fieldAssignee")]),
  ];
  const assignmentReadBlocked = profileTargetId ? profileTargetMissing : membersState !== "ready";
  const submitHint = !profileTargetId && membersState !== "ready"
    ? message(membersState === "loading" ? "assignmentLoading" : "assignmentLoadFailed")
    : profileTargetMissing
      ? profileText("profileTargetRefresh")
      : missingFields.length === 0
      ? null
      : missingFields.length === 1
        ? message("missingOne", { field: missingFields[0] })
        : message("missingMany", {
            fields: missingFields.slice(0, -1).join(", "),
            last: missingFields[missingFields.length - 1],
          });

  // The page's query string, read on the client only so SSR stays stable.
  const search = useClientValue(readLocationSearch, null);
  // A routine step link (?routine=&step=&date=) fills the form once.
  const [routineLinkRead, setRoutineLinkRead] = useState(false);
  if (search !== null && !routineLinkRead) {
    setRoutineLinkRead(true);
    const params = new URLSearchParams(search);
    const name = normalizeRoutineName(params.get("routine"));
    if (!review && name && name.length <= ROUTINE_NAME_MAX) {
      setRoutine(name);
      const step = Number(params.get("step"));
      if (Number.isInteger(step) && step >= 1 && step <= ROUTINE_ORDER_MAX)
        setRoutineOrder(String(step));
      const date = params.get("date");
      if (date && parseDateOnly(date)) {
        setDueDate(date);
        setWeeklyStart(date);
      }
    }
  }

  // Smart default: a new chore is due today (the person's local day). Runs once
  // the local day is known, after the caller's ?date= above, and never replaces
  // a date that is already set, a capture-review draft, or a cleared field.
  const [dueDateDefaulted, setDueDateDefaulted] = useState(false);
  if (!review && !dueDateDefaulted && todayKey) {
    setDueDateDefaulted(true);
    setDueDate((current) => current || todayKey);
  }

  // ?profile= picks that profile once the household's profiles are known
  // (checked again whenever the profile list changes).
  const [profileLinkFor, setProfileLinkFor] = useState<{
    options: typeof profileOptions;
    searchRead: boolean;
  } | null>(null);
  if (
    profileLinkFor?.options !== profileOptions ||
    profileLinkFor.searchRead !== (search !== null)
  ) {
    setProfileLinkFor({ options: profileOptions, searchRead: search !== null });
    const requestedProfileId =
      !review && search !== null
        ? new URLSearchParams(search).get("profile")
        : null;
    const requestedProfile =
      requestedProfileId && profileOptions.length > 0
        ? findActiveHouseholdProfile(profileOptions, requestedProfileId)
        : null;
    if (requestedProfile)
      setAssignmentTarget((current) =>
        current.id ? current : { kind: "profile", id: requestedProfile.id },
      );
  }

  useEffect(() => {
    let retired = false;
    const controller = new AbortController();
    async function loadFamilyMembers() {
      const result = await requestOwnedJson("/api/family/members", { signal: controller.signal }, 256 * 1024);
      if (retired) return;
      const body = result.kind === "reply" && result.response.ok && result.body && typeof result.body === "object"
        ? result.body as { members?: unknown } : null;
      const rows = body?.members;
      if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object" || Array.isArray(row)
        || typeof row.id !== "string" || !row.id || row.id.length > 128
        || typeof row.name !== "string" || typeof row.role !== "string")
        || new Set(rows.map(row => row.id)).size !== rows.length) {
        setMembersState("failed"); return;
      }
      // Retain only the selector's public fields, never member email/extra data.
      const members = rows.map(row => ({ id: row.id as string, name: row.name as string, role: row.role as string }));
      setFamilyMembers(members); setMembersState("ready");
      const params = new URLSearchParams(window.location.search);
      // Captured tasks require a deliberate choice. A profile query must not
      // silently become the first account if that profile is not available.
      if (!reviewRef.current && members.length > 0 && !params.get("profile")) {
        const requested = params.get("member");
        setAssignmentTarget(current => current.kind === "profile" || current.id ? current : {
          kind: "account", id: members.find(member => member.id === requested)?.id ?? members[0].id,
        });
      }
    }
    void loadFamilyMembers();
    return () => { retired = true; controller.abort(); };
  }, [targetsAttempt]);

  useEffect(() => {
    let retired = false;
    const controller = new AbortController();
    async function loadProfiles() {
      const result = await requestOwnedJson("/api/family/profiles", { signal: controller.signal }, 256 * 1024);
      if (retired) return;
      setProfilesLoading(false);
      // A disabled profile capability remains optional; failures are not an
      // authoritative empty profile list and must not clear a selected draft.
      if (result.kind === "reply" && (result.response.status === 404 ||
        (result.response.status === 409 && readApiErrorCode(result.body) === "PROFILE_SETUP_UNSUPPORTED"))) {
        setProfileOptions([]); setProfileRecurrenceSupported(false); setProfilesUnsupported(true); return;
      }
      const profiles = result.kind === "reply" && result.response.ok ? readHouseholdProfilesResponse(result.body) : null;
      if (!profiles) { setProfilesFailed(true); return; }
      setProfileRecurrenceSupported(profiles.profileChoreSupported === true && profiles.profileChoreRecurrenceSupported === true);
      setProfileOptions(profiles.profileChoreSupported ? profiles.profiles.filter(profile => !profile.archived_at) : []);
    }
    void loadProfiles();
    return () => { retired = true; controller.abort(); };
  }, [targetsAttempt]);

  // Initial state is already "loading"; a retry resets it before reading.
  const retryAssignmentTargets = () => {
    setMembersState("loading");
    setProfilesFailed(false); setProfilesUnsupported(false); setProfilesLoading(true);
    setTargetsAttempt(attempt => attempt + 1);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!live.current || submitPending.current || accountSaveState !== "editing" || photoUploadPending.current || assignmentReadBlocked) return;
    if (frequency === "weekly" && !weeklyDays.length) {
      setError(message("chooseWeekday"));
      return;
    }
    if (
      reviewRef.current &&
      ((frequency !== "weekly" && !parseDateOnly(dueDate)) ||
        (routine.trim() && routineOrder && !/^[0-9]+$/.test(routineOrder)))
    ) {
      setError(message("createFailed"));
      return;
    }
    // Weekly retry identity follows the reviewed weekday/start choice, not
    // a newly computed occurrence after midnight. Its wire body stays frozen.
    const profileIntentSignature = canonicalBodySignature({
      protocol: 2, selection: { memberId: assignmentTarget.id }, title: title.trim(),
      description: description.trim() || null, points: 10,
      due_date: frequency === "weekly" ? weeklyStart || null : dueDate,
      difficulty, frequency, weekly_days: frequency === "weekly" ? [...weeklyDays].sort((a, b) => a - b) : [],
      photo_url: photoUrl, icon, ...routineRequestFields(routine, routineOrder),
    });
    const originalProfileIntent = !reviewRef.current && assignmentTarget.kind === "profile"
      ? (profilePendingRequest.current?.draftRevision === profileDraftRevision.current
        ? profilePendingRequest.current : profileAmbiguousKeys.current.get(profileIntentSignature))
      : null;
    const viewDay = toDateOnlyLocal(new Date());
    if (
      frequency === "weekly" &&
      weeklyStart &&
      (!parseDateOnly(weeklyStart) || (!originalProfileIntent && weeklyStart < viewDay))
    ) {
      setError(message("weeklyStartInvalid"));
      return;
    }
    const weeklyDueDate =
      frequency === "weekly"
        ? originalProfileIntent && typeof originalProfileIntent.body.due_date === "string"
          ? originalProfileIntent.body.due_date
          : nextSelectedWeekday(
            parseDateOnly(weeklyStart || viewDay)!,
            weeklyDays,
            true,
          )!
            .toISOString()
            .slice(0, 10)
        : null;
    const profileTarget =
      assignmentTarget.kind === "profile"
        ? findActiveHouseholdProfile(profileOptions, assignmentTarget.id)
        : null;
    const isProfileTarget = assignmentTarget.kind === "profile";
    if (isProfileTarget && !profileTarget) {
      setError(profileText("profileTargetRefresh"));
      return;
    }
    if (
      isProfileTarget &&
      frequency !== "once" &&
      !profileRecurrenceSupported
    ) {
      setError(profileText("profileTargetRecurrenceUnsupported"));
      return;
    }
    if (
      reviewRef.current &&
      !isProfileTarget &&
      (rotating
        ? !rotation.every((id) =>
            familyMembers.some((member) => member.id === id),
          )
        : !familyMembers.some((member) => member.id === assignedTo))
    ) {
      setError(message("fieldAssignee"));
      return;
    }
    submitPending.current = true;
    const submittedDraftSignature = reviewSignature;
    const epoch = ++submitEpoch.current;
    const current = () => live.current && submitEpoch.current === epoch;
    setLoading(true);
    setError(null); setReceiptFeedback(null);
    const submittedProfileDraftRevision = isProfileTarget
      ? profileDraftRevision.current
      : null;
    let submittedProfileRequest: typeof profilePendingRequest.current = null;

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      let requestBody: Record<string, unknown>;
      if (profileTarget) {
        const profileDueDate =
          frequency === "weekly" ? weeklyDueDate! : dueDate;
        const computedRequestBody: Record<string, unknown> = {
          protocol: 2,
          selection: { memberId: profileTarget.id },
          title: title.trim(),
          description: description.trim() || null,
          points: 10,
          due_date: profileDueDate,
          difficulty,
          frequency,
          weekly_days: frequency === "weekly" ? weeklyDays : [],
          photo_url: photoUrl,
          icon,
          ...routineRequestFields(routine, routineOrder),
        };
        if (reviewRef.current) {
          parseReviewedChore("chore.profile.create", computedRequestBody);
          reviewRef.current.onReview(captureChoreDraft.parse(reviewState), {
            action: "chore.profile.create",
            body: JSON.stringify(computedRequestBody),
          });
          return;
        }
        const pending = profilePendingRequest.current;
        let signature: string;
        let key: string;
        let issuedAt: number;
        if (pending && pending.draftRevision === profileDraftRevision.current) {
          requestBody = pending.body; signature = pending.signature; key = pending.key; issuedAt = pending.issuedAt;
        } else {
          signature = profileIntentSignature;
          const previous = profileAmbiguousKeys.current.get(signature);
          requestBody = previous?.body ?? JSON.parse(JSON.stringify(computedRequestBody));
          key = previous?.key ?? (profileIdempotencyKey.current?.signature === signature ? profileIdempotencyKey.current.key : newIdempotencyKey());
          issuedAt = previous?.issuedAt ?? (profileIdempotencyKey.current?.signature === signature ? profileIdempotencyKey.current.issuedAt : Date.now());
          profilePendingRequest.current = { body: requestBody, key, signature, issuedAt, draftRevision: profileDraftRevision.current };
        }
        profileIdempotencyKey.current = { key, signature, issuedAt };
        const now = Date.now();
        if (!Number.isSafeInteger(issuedAt) || issuedAt < 0 || now < issuedAt || now - issuedAt >= IDEMPOTENCY_TTL_MS) {
          setProfileRetryAgeHeld(true); setError(message("profileRetryExpired")); return;
        }
        submittedProfileRequest = profilePendingRequest.current;
        rememberOriginalRecovery(Object.freeze({ action: "chore.profile.create", key, body: JSON.stringify(requestBody) }));
        headers[IDEMPOTENCY_HEADER] = key;
      } else {
        requestBody = {
          title,
          description: description || null,
          points,
          // Taking turns: the first person in the order takes the first one.
          ...(rotating ? { rotation } : { assigned_to: assignedTo }),
          // Occurrence dates remain internal; weekly users choose weekdays.
          due_date: frequency === "weekly" ? weeklyDueDate! : dueDate,
          difficulty,
          frequency,
          ...(frequency === "weekly" ? { weekly_days: weeklyDays } : {}),
          photo_url: photoUrl,
          icon,
          ...routineRequestFields(routine, routineOrder),
        };
      }
      if (reviewRef.current) {
        if (!/^[0-9]+$/.test(pointsInput)) throw new Error("Invalid points");
        parseReviewedChore("chore.create", requestBody);
        reviewRef.current.onReview(captureChoreDraft.parse(reviewState), {
          action: "chore.create",
          body: JSON.stringify(requestBody),
        });
        return;
      }
      let res: Response;
      let raw: unknown;
      if (isProfileTarget) {
        const controller = new AbortController(); submitController.current = controller;
        const result = await requestOwnedJson("/api/chores/create", {
          method: "POST", signal: controller.signal, headers, body: JSON.stringify(requestBody),
        }, 512 * 1024);
        if (!current()) return;
        if (result.kind !== "reply") { retainProfileRequest(submittedProfileRequest); setError(profileText("profileTargetError")); return; }
        res = result.response; raw = result.body;
      } else {
        const packet = Object.freeze({ key: newIdempotencyKey(), body: JSON.stringify(requestBody), issuedAt: Date.now(), owner: contextIdentity ? { ...contextIdentity } : undefined });
        rememberAccountRequest(packet);
        rememberOriginalRecovery(Object.freeze({ action: "chore.create", key: packet.key, body: packet.body }));
        const controller = new AbortController(); submitController.current = controller;
        const result = await requestOwnedJson("/api/chores/create", {
          method: "POST", signal: controller.signal,
          headers: { ...headers, [IDEMPOTENCY_HEADER]: packet.key, ...(packet.owner ? { "X-Chore-Create-Actor": packet.owner.userId, "X-Chore-Create-Household": packet.owner.familyId } : {}) }, body: packet.body,
        }, 512 * 1024);
        if (!current()) return;
        if (result.kind !== "reply") { setAccountSaveState("unknown"); return; }
        res = result.response; raw = result.body;
      }
      if (!current()) return;
      const data = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;

      if (!res.ok) {
        if (isProfileTarget) {
          const code = readApiErrorCode(data);
          if (res.status >= 500 || [401, 403, 408, 409, 425, 429].includes(res.status)) retainProfileRequest(submittedProfileRequest);
          if ([401, 403].includes(res.status)) { setAccountSaveState("unknown"); return; }
          if (code === "MEMBER_PROTOCOL_UNAVAILABLE") {
            const signature = submittedProfileRequest?.signature;
            // A later capability refusal cannot prove an earlier uncertain
            // request did not commit. Keep its original body/key/issue time.
            if (!signature || !profileAmbiguousKeys.current.has(signature)) {
              profileIdempotencyKey.current = null;
              profilePendingRequest.current = null;
            }
            setError(
              profileText(
                frequency !== "once"
                  ? "profileTargetRecurrenceUnsupported"
                  : "profileTargetUnsupported",
              ),
            );
          } else {
            setError(profileText("profileTargetError"));
          }
        } else {
          if (res.status >= 500 || [401, 403, 408, 409, 425, 429].includes(res.status)) {
            setAccountSaveState("unknown"); return;
          }
          rememberAccountRequest(null);
          setError(
            typeof data?.error === "string"
              ? data.error
              : message("createFailed"),
          );
        }
        return;
      }

      if (
        isProfileTarget &&
        !readProfileChoreCreateSuccess(data, profileTarget?.id)
      ) {
        retainProfileRequest(submittedProfileRequest);
        setError(profileText("invalidResponse"));
        return;
      }

      if (!isProfileTarget) {
        const chore = data?.chore;
        if (!chore || typeof chore !== "object" || Array.isArray(chore)
          || typeof (chore as { id?: unknown }).id !== "string" || !(chore as { id: string }).id) {
          setAccountSaveState("unknown"); return;
        }
        setAccountSaveState("confirmed");
      }

      // A native event can still reach a controlled input while a request is
      // in flight (for example through automation). Keep a newly edited draft
      // on screen instead of letting an older response navigate away.
      if (
        isProfileTarget
          ? submittedProfileDraftRevision !== profileDraftRevision.current
          : submittedDraftSignature !== currentDraftSignature.current
      ) {
        return;
      }

      if (isProfileTarget && profileIdempotencyKey.current) {
        profileAmbiguousKeys.current.delete(
          profileIdempotencyKey.current.signature,
        );
        profileIdempotencyKey.current = null;
        profilePendingRequest.current = null;
      }
      if ((await navigation?.releaseBeforeNavigation()) === false || !current()) return;
      router.push("/dashboard/chores");
      router.refresh();
    } catch {
      if (!current()) return;
      if (!isProfileTarget && accountRequest.current) { setAccountSaveState("unknown"); return; }
      if (isProfileTarget) retainProfileRequest(submittedProfileRequest);
      setError(
        isProfileTarget
          ? profileText("profileTargetError")
          : message("unexpected"),
      );
    } finally {
      if (current()) { submitController.current = null; submitPending.current = false; setLoading(false); }
    }
  };

  const checkOriginalSave = useCallback(async () => {
    const original = originalRecoveryRequest.current;
    if (!original || !live.current || submitPending.current || photoUploadPending.current) return;
    submitPending.current = true;
    const epoch = ++submitEpoch.current;
    const controller = new AbortController(); submitController.current = controller;
    const current = () => live.current && submitEpoch.current === epoch;
    setCheckingReceipt(true); setReceiptFeedback(null);
    const result = await runOwnedForeground(async signal => {
      const { inspectChoreCreateReceipt } = await import("@/lib/review-document-receipts");
      if (signal.aborted) return { kind: "unknown" as const };
      return { kind: "proof" as const, proof: await inspectChoreCreateReceipt(original, signal) };
    }, { signal: controller.signal });
    if (!current()) return;
    if (result.kind === "unknown") setReceiptFeedback("choreReceiptUnavailable");
    else {
      const proof = result.proof;
      if (proof.state === "committed") {
        setReceiptFeedback(proof.current === "present" ? "choreReceiptPresent" : proof.current === "removed" ? "choreReceiptRemoved" : "choreReceiptUnknown");
        if (proof.current === "present") setAccountSaveState("confirmed");
        else setAccountSaveState("unknown");
      } else {
        setReceiptFeedback(proof.state === "pending" ? "choreReceiptPending" : proof.state === "expired" ? "choreReceiptExpired" : proof.state === "absent" ? "choreReceiptAbsent" : "choreReceiptRefused");
        // No read result can establish permission to recreate or renew a key.
        setAccountSaveState("unknown");
      }
    }
    submitController.current = null; submitPending.current = false; setCheckingReceipt(false);
  }, []);

  // Inspect the original receipt once after uncertainty; never resend a write.
  useEffect(() => {
    const original = originalRecoveryRequest.current;
    if (accountSaveState !== "unknown" || loading || !original || review || autoReceiptKey.current === original.key) return;
    autoReceiptKey.current = original.key;
    void checkOriginalSave();
  }, [accountSaveState, loading, review, checkOriginalSave]);
  const retryOriginalAccountSave = async () => {
    const packet = accountRequest.current;
    const original = originalRecoveryRequest.current;
    const age = packet ? Date.now() - packet.issuedAt : -1;
    if (!packet?.owner || original?.action !== "chore.create" || packet.key !== original.key || packet.body !== original.body
      || age < 0 || age >= IDEMPOTENCY_TTL_MS || !live.current || submitPending.current || photoUploadPending.current) return;
    submitPending.current = true;
    const epoch = ++submitEpoch.current;
    const controller = new AbortController(); submitController.current = controller;
    const current = () => live.current && submitEpoch.current === epoch;
    setLoading(true); setReceiptFeedback(null);
    try {
      const result = await requestOwnedJson("/api/chores/create", {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", [IDEMPOTENCY_HEADER]: packet.key, "X-Chore-Create-Actor": packet.owner.userId, "X-Chore-Create-Household": packet.owner.familyId },
        body: packet.body,
      }, 512 * 1024);
      if (!current()) return;
      const body = result.kind === "reply" && result.body && typeof result.body === "object"
        ? result.body as { chore?: { id?: unknown } } : null;
      if (result.kind === "reply" && result.response.ok && typeof body?.chore?.id === "string" && body.chore.id) {
        setAccountSaveState("confirmed");
      } else setReceiptFeedback("choreReceiptUnavailable");
    } finally {
      if (current()) { submitController.current = null; submitPending.current = false; setLoading(false); }
    }
  };
  // eslint-disable-next-line react-hooks/purity -- retry window is re-checked against the clock on each render by design
  const accountRetryAge = shownAccountRequest ? Date.now() - shownAccountRequest.issuedAt : -1;
  const canRetryAccountSave = !!shownAccountRequest?.owner && shownOriginalRecovery?.action === "chore.create"
    && accountRetryAge >= 0 && accountRetryAge < IDEMPOTENCY_TTL_MS;

  const receiptControls = shownOriginalRecovery && !review ? <div className="space-y-2">
    <button type="button" className="btn-plain min-h-11" disabled={busy} onClick={() => void checkOriginalSave()}>{message(checkingReceipt ? "checkingSavedChore" : "checkSavedChore")}</button>
    {receiptFeedback && <p role="status" className="text-sm text-label-secondary">{message(receiptFeedback)}</p>}
  </div> : null;

  if (accountSaveState !== "editing") return <div role="status" className="rounded-2xl border border-border bg-surface-fill p-5 space-y-3">
    <p>{message(accountSaveState === "confirmed" ? "accountSaveConfirmed" : "accountSaveUnknown")}</p>
    <p className="text-sm text-label-secondary">{message(accountSaveState === "confirmed" ? "accountSaveConfirmedHelp" : "accountSaveRecoveryLimit")}</p>
    {accountSaveState === "unknown" && <>
      {receiptControls}
      {canRetryAccountSave && <button type="button" className="btn-filled min-h-11" disabled={busy} onClick={() => void retryOriginalAccountSave()}>{message(loading ? "retryingOriginalSave" : "retryOriginalSave")}</button>}
    </>}
    <button type="button" className="btn-tinted min-h-11" disabled={busy} onClick={async () => {
      const epoch = submitEpoch.current;
      if ((await navigation?.releaseBeforeNavigation()) === false || !live.current || epoch !== submitEpoch.current) return;
      router.push("/dashboard/chores"); router.refresh();
    }}>{message("checkChores")}</button>
  </div>;

  return (
    <div className={inSheet ? "" : "max-w-xl mx-auto pb-20"}>
      {!inSheet && (
        <>
          {/* Back nav */}
          <div className="px-4 pt-4">
            {busy ? (
              <span
                aria-disabled="true"
                data-testid="chore-create-back-busy"
                className="btn-plain text-base py-2 min-h-[44px]"
              >
                <ArrowLeft className="w-5 h-5" />
                <span>{message("back")}</span>
              </span>
            ) : (
              <Link
                href="/dashboard/chores"
                className="btn-plain text-base py-2 min-h-[44px]"
              >
                <ArrowLeft className="w-5 h-5" />
                <span>{message("back")}</span>
              </Link>
            )}
          </div>

          <div className="px-4 pt-4">
            <h1 className="text-large-title font-display">
              {message("newTitle")}
            </h1>
            <p className="text-subhead text-label-secondary mt-1">
              {message("newDescription")}
            </p>
          </div>
        </>
      )}
      <form
        id={`${fieldId}-form`}
        onSubmit={handleSubmit}
        className={inSheet ? "space-y-4" : "mt-6 space-y-4 px-4"}
      >
        {error && (
          <div className="card-apple p-4 border border-[var(--danger)]">
            <p className="text-body text-[var(--danger-text)]">{error}</p>
            {receiptControls}
            {profileRetryAgeHeld && <Link href="/dashboard/chores" className="btn-plain inline-flex min-h-11 items-center">{message("checkChores")}</Link>}
          </div>
        )}

        <fieldset
          disabled={busy}
          className="m-0 min-w-0 space-y-4 border-0 p-0"
          aria-busy={busy}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {/* Title */}
            <div>
              <label className="label-apple" htmlFor="title">
                {message("title")}
              </label>
              <input
                id="title"
                maxLength={500}
                type="text"
                required
                value={title}
                onChange={(e) => {
                  markProfileDraftEdited();
                  setTitle(e.target.value);
                }}
                className="input-apple"
                placeholder={message("titlePlaceholder")}
              />
            </div>

            {/* Points + Assignee row (points only with Points & streaks on;
            no assignee while taking turns: the order decides) */}
            <div className="space-y-3">
              {!rotating && (
                <div>
                  <label className="label-apple" htmlFor="assignedTo">
                    {message("assignTo")}
                  </label>
                  <select
                    id="assignedTo"
                    required
                    value={
                      profileTargetId
                        ? `profile:${profileTargetId}`
                        : assignedTo
                    }
                    onChange={(e) => {
                      markProfileDraftEdited();
                      const value = e.target.value;
                      if (value.startsWith("profile:")) {
                        setAssignmentTarget({
                          kind: "profile",
                          id: value.slice("profile:".length),
                        });
                        setTakeTurns(false);
                      } else {
                        setAssignmentTarget({ kind: "account", id: value });
                      }
                    }}
                    className="input-apple"
                  >
                    {review && (
                      <option value="">{message("fieldAssignee")}</option>
                    )}
                    {familyMembers.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name}
                      </option>
                    ))}
                    {profileOptions.length > 0 && (
                      <optgroup label={profileText("profileTargets")}>
                        {profileOptions.map((profile) => (
                          <option
                            key={profile.id}
                            value={`profile:${profile.id}`}
                          >
                            {profile.name} ·{" "}
                            {profileText(
                              profile.role === "child"
                                ? "roleChild"
                                : profile.role === "teen"
                                  ? "roleTeen"
                                  : "roleParent",
                            )}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  {membersState === "loading" && <p role="status" className="text-footnote text-label-secondary mt-1.5">{message("assignmentLoading")}</p>}
                  {(membersState === "failed" || profilesFailed || (profilesUnsupported && profileTargetId)) && <div className="mt-1.5 space-y-1">
                    <p role="alert" className="text-footnote text-danger-text">{message(membersState === "failed" ? "assignmentLoadFailed" : "profileChoicesLoadFailed")}</p>
                    <button type="button" className="btn-plain min-h-11" disabled={busy || membersState === "loading"} onClick={retryAssignmentTargets}>{message("retryAssignments")}</button>
                  </div>}
                  {profileTargetId && (
                    <p className="text-footnote text-label-secondary mt-1.5">
                      {profileRecurrenceSupported
                        ? profileText("profileTargetRecurrence")
                        : profileText("profileTargetOnce")}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {/* Frequency picker */}
            <div>
              <p id={`${fieldId}-frequency`} className="label-apple">
                {message("frequency")}
              </p>
              <div
                role="group"
                aria-labelledby={`${fieldId}-frequency`}
                className="flex bg-[var(--surface-fill)] rounded-lg p-1 gap-1"
              >
                {frequencyOptions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      markProfileDraftEdited();
                      setFrequency(opt.value);
                    }}
                    disabled={
                      Boolean(profileTargetId) &&
                      !profileRecurrenceSupported &&
                      opt.value !== "once"
                    }
                    aria-pressed={frequency === opt.value}
                    className={cn(
                      "flex-1 min-h-[44px] py-2 rounded-md text-sm font-medium transition-all duration-200",
                      frequency === opt.value
                        ? "bg-[var(--surface-elevated)] text-label-primary shadow-sm"
                        : "text-label-secondary hover:text-label-primary",
                    )}
                  >
                    {message(opt.label)}
                  </button>
                ))}
              </div>
              {frequency !== "once" && (
                <p className="text-footnote text-label-tertiary mt-1.5">
                  {message("repeatDescription", {
                    when:
                      frequency === "weekly"
                        ? message("repeatWeekdays")
                        : frequency === "daily"
                          ? message("repeatDaily")
                          : message("repeatMonthly"),
                  })}
                </p>
              )}
            </div>

            {/* Weekly schedules use weekdays; no user-entered due date. */}
            {frequency !== "weekly" && (
              <div>
                <label className="label-apple" htmlFor="dueDate">
                  {message(frequency === "once" ? "dueDate" : "startDate")}
                </label>
                <input
                  id="dueDate"
                  type={review ? "text" : "date"}
                  maxLength={80}
                  placeholder={review ? message("datePlaceholder") : undefined}
                  required
                  value={dueDate}
                  onChange={(e) => {
                    markProfileDraftEdited();
                    setDueDate(e.target.value);
                  }}
                  className="input-apple"
                  min={todayKey ?? undefined}
                />
              </div>
            )}
          </div>

          {frequency === "monthly" && <MonthlyScheduleHint />}

          {frequency === "weekly" && (
            <div className="space-y-3">
              <WeeklyDaysPicker
                days={weeklyDays}
                onChange={(days) => {
                  markProfileDraftEdited();
                  setWeeklyDays(days);
                }}
              />
              <details className="rounded-xl bg-[var(--surface-fill)] p-3">
                <summary className="min-h-[44px] cursor-pointer py-2 text-subhead">
                  {message("weeklyStartLater")}
                </summary>
                <label
                  className="label-apple"
                  htmlFor={`${fieldId}-weekly-start`}
                >
                  {message("weeklyStart")}
                </label>
                <input
                  id={`${fieldId}-weekly-start`}
                  className="input-apple"
                  type={review ? "text" : "date"}
                  maxLength={80}
                  placeholder={review ? message("datePlaceholder") : undefined}
                  value={weeklyStart}
                  // Profile retries may intentionally reuse a reviewed weekly
                  // start after midnight. Let submit-time policy distinguish
                  // that frozen request from a new stale date; a native min
                  // would block the retry before handleSubmit can inspect it.
                  min={profileTargetId ? undefined : todayKey ?? undefined}
                  aria-describedby={`${fieldId}-weekly-start-help`}
                  onChange={(event) => {
                    markProfileDraftEdited();
                    setWeeklyStart(event.target.value);
                  }}
                />
                <p
                  id={`${fieldId}-weekly-start-help`}
                  className="text-footnote text-label-secondary"
                >
                  {message("weeklyStartHelp")}
                </p>
              </details>
            </div>
          )}

          {/* Take turns (O-39): repeating chores only */}
          {frequency !== "once" && !profileTargetId && (
            <TakeTurnsPicker
              members={familyMembers}
              on={takeTurns}
              onToggle={setTakeTurns}
              order={rotation}
              onOrderChange={setRotation}
            />
          )}

          <ChoreFormSection
            title={message(
              gamification && !profileTargetId ? "detailsPoints" : "details",
            )}
            summary={[
              ...(description.trim() ? [message("instructionsAdded")] : []),
              message("difficultySummary", {
                difficulty: message(
                  difficultyOptions.find(
                    (option) => option.value === difficulty,
                  )!.label,
                ),
              }),
              ...(gamification && !profileTargetId
                ? [message("pointsSummary", { count: points })]
                : []),
            ].join(" · ")}
          >
            {/* Description */}
            <div>
              <label className="label-apple" htmlFor="description">
                {message("description")}
              </label>
              <textarea
                id="description"
                maxLength={1000}
                value={description}
                onChange={(e) => {
                  markProfileDraftEdited();
                  setDescription(e.target.value);
                }}
                className="input-apple min-h-[80px] resize-none"
                placeholder={message("descriptionPlaceholder")}
                rows={3}
              />
            </div>

            {/* Difficulty picker */}
            <div>
              <p id={`${fieldId}-difficulty`} className="label-apple">
                {message("difficulty")}
              </p>
              <div
                role="group"
                aria-labelledby={`${fieldId}-difficulty`}
                className="grid grid-cols-3 gap-2"
              >
                {difficultyOptions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      markProfileDraftEdited();
                      setDifficulty(opt.value);
                    }}
                    aria-pressed={difficulty === opt.value}
                    className={cn(
                      "py-3 rounded-[var(--radius-md)] border text-center transition-all duration-200",
                      difficulty === opt.value
                        ? "border-[var(--accent)] bg-[var(--accent-tint)] text-[var(--accent)]"
                        : "border-[var(--surface-separator)] bg-[var(--surface-fill)] text-label-primary",
                    )}
                  >
                    <div className="text-body font-semibold">
                      {message(opt.label)}
                    </div>
                    <div className="text-caption-1 text-label-secondary mt-0.5">
                      {message(opt.description)}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {gamification && !profileTargetId && (
              <div>
                <label className="label-apple" htmlFor="points">
                  {message("points")}
                </label>
                <input
                  id="points"
                  type={review ? "text" : "number"}
                  inputMode="numeric"
                  min="0"
                  max="1000"
                  value={pointsInput}
                  onChange={(e) => setPoints(e.target.value)}
                  className="input-apple"
                />
              </div>
            )}
          </ChoreFormSection>

          <ChoreFormSection
            title={message("picturesRoutine")}
            summary={[
              routine.trim()
                ? `${routine}${routineOrder ? ` · ${message("step")} ${routineOrder}` : ""}`
                : message("noRoutine"),
              localizedChoreRoutineIconLabel(locale, icon) ??
                routineIconLabel(icon) ??
                message("noPicture"),
            ].join(" · ")}
          >
            {/* Picture routines (#272): picture, routine and step */}
            <RoutineIconPicker
              value={icon}
              onChange={(value) => {
                markProfileDraftEdited();
                setIcon(value);
              }}
            />
            <RoutineFields
              preservePartialNumbers={Boolean(review)}
              routine={routine}
              onRoutineChange={(value) => {
                markProfileDraftEdited();
                setRoutine(value);
              }}
              order={routineOrder}
              onOrderChange={(value) => {
                markProfileDraftEdited();
                setRoutineOrder(value);
              }}
            />
          </ChoreFormSection>

          <ChoreFormSection
            title={message("photo")}
            summary={
              photoUploading
                ? message("uploading")
                : photoPreview
                  ? message("photoSelected")
                  : message("optionalPhoto")
            }
          >
            {/* Photo attach */}
            <div>
              <p id={`${fieldId}-photo`} className="label-apple">
                {message("photo")}
              </p>
              <input
                ref={fileInputRef}
                aria-labelledby={`${fieldId}-photo`}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const input = e.currentTarget;
                  const file = input.files?.[0];
                  if (!file || !live.current || photoUploadPending.current || submitPending.current || accountSaveState !== "editing") return;
                  if (file.size > CHORE_PHOTO_MAX_BYTES) {
                    input.value = ""; setPhotoError("uploadTooLarge"); return;
                  }
                  photoUploadPending.current = true;
                  const epoch = ++photoEpoch.current;
                  const controller = new AbortController(); photoController.current = controller;
                  const current = () => live.current && photoEpoch.current === epoch;
                  setPhotoError(null);
                  markProfileDraftEdited();
                  setPhotoUploading(true);
                  try {
                    const fd = new FormData(); fd.append("file", file);
                    const result = await requestOwnedJson("/api/upload", {
                      method: "POST", body: fd, signal: controller.signal,
                    }, 64 * 1024);
                    if (!current()) return;
                    if (result.kind !== "reply") { setPhotoError("uploadUnconfirmed"); return; }
                    const data = result.body && typeof result.body === "object" ? result.body as { url?: unknown } : null;
                    if (!result.response.ok) { setPhotoError(result.response.status >= 500 || [401, 403, 408, 409, 425, 429].includes(result.response.status) ? "uploadUnconfirmed" : "uploadFailed"); return; }
                    if (!isChorePhotoPath(data?.url)) { setPhotoError("uploadUnconfirmed"); return; }
                    setPhotoUrl(data.url); setPhotoPreview(data.url);
                  } catch {
                    if (current()) setPhotoError("uploadUnconfirmed");
                  } finally {
                    if (current()) {
                      input.value = ""; photoController.current = null;
                      photoUploadPending.current = false; setPhotoUploading(false);
                    }
                  }
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy}
                aria-describedby={
                  photoError
                    ? `${fieldId}-photo ${fieldId}-photo-error`
                    : `${fieldId}-photo`
                }
                className={cn(
                  "w-full py-3 rounded-[var(--radius-md)] border transition-all duration-200 text-center",
                  photoPreview
                    ? "border-[var(--success)] bg-[var(--success-tint)] text-success-text"
                    : "border-[var(--surface-separator)] bg-[var(--surface-fill)] text-label-secondary",
                )}
              >
                {photoUploading ? (
                  <span className="text-sm">{message("uploading")}</span>
                ) : photoPreview ? (
                  <span className="text-sm">{message("photoSelected")}</span>
                ) : (
                  <>
                    <Camera className="w-5 h-5 mx-auto mb-1" />
                    <span className="text-sm">{message("addPhoto")}</span>
                  </>
                )}
              </button>
              {photoError && (
                <p
                  id={`${fieldId}-photo-error`}
                  role="alert"
                  className="mt-2 text-body text-[var(--danger-text)]"
                >
                  {message(photoError)}
                </p>
              )}
              {photoPreview && (
                <div className="mt-2 relative w-24 h-24 rounded-[var(--radius-md)] overflow-hidden border border-[var(--surface-separator)]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photoPreview}
                    alt={message("preview")}
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!live.current || photoUploadPending.current || submitPending.current) return;
                      photoEpoch.current++;
                      markProfileDraftEdited();
                      setPhotoError(null);
                      setPhotoUrl(null);
                      setPhotoPreview(null);
                    }}
                    disabled={busy}
                    aria-label={message("removePhoto")}
                    className="absolute top-0 right-0 flex h-11 w-11 items-start justify-end p-1"
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--danger)] text-xs text-white"
                    >
                      ✕
                    </span>
                  </button>
                </div>
              )}
            </div>
          </ChoreFormSection>
        </fieldset>

        {/* Submit */}
        <FormSheetActions>
          <div className="pt-2">
            <button
              type="submit"
              form={`${fieldId}-form`}
              disabled={busy || profileRetryAgeHeld || submitHint !== null}
              aria-describedby={submitHint ? `${fieldId}-submit-hint` : undefined}
              className="btn-filled w-full"
            >
              {loading
                ? message("creating")
                : (review?.submitLabel ?? message("create"))}
            </button>
            {submitHint && (
              <p
                id={`${fieldId}-submit-hint`}
                className="text-footnote text-label-secondary mt-2 text-center"
              >
                {submitHint}
              </p>
            )}
          </div>
        </FormSheetActions>
      </form>
    </div>
  );
}
