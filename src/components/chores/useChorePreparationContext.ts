"use client";
import * as React from "react";
import { requestOwnedJson } from "@/lib/owned-request-http";
import {
  chorePreparationContext,
  type ChorePreparationContext,
} from "@/lib/event-preparation/origin-contract";
type Identity = { userId: string; familyId: string };
type Owner = ChorePreparationContext["owner"];
const personal = () =>
  typeof window !== "undefined" &&
  document.visibilityState === "visible" &&
  !window.location.pathname.startsWith("/device") &&
  !new URLSearchParams(window.location.search)
    .getAll("mode")
    .includes("fridge");
type ContextRead =
  | { kind: "retired" }
  | { kind: "skip" }
  | {
      kind: "read";
      backlinks: ChorePreparationContext["backlinks"];
      origins: ChorePreparationContext["origins"];
      ownContext: ChorePreparationContext["ownContext"];
    };
/** Reads every history window for one person/generation boundary. `current`
 * is checked after each response; a stale response is reported as `skip`. */
async function readPreparationContext(
  ids: string[],
  identity: Identity,
  priorOwner: Owner | null,
  remember: (owner: Owner) => void,
  signal: AbortSignal,
  current: () => boolean,
): Promise<ContextRead> {
  let owner = priorOwner;
  const backlinks: ChorePreparationContext["backlinks"] = {},
    origins: ChorePreparationContext["origins"] = {},
    ownContext: ChorePreparationContext["ownContext"] = {};
  for (let offset = 0; offset < ids.length; offset += 150) {
    const batch = ids.slice(offset, offset + 150),
      allowed = new Set(batch);
    const result = await requestOwnedJson(
      "/api/chores/preparation-context",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({ ids: batch }),
      },
      256 * 1024,
    );
    if (!current()) return { kind: "skip" };
    if (result.kind !== "reply") return { kind: "skip" };
    if ([401, 403].includes(result.response.status)) return { kind: "retired" };
    if (!result.response.ok) return { kind: "skip" };
    const data = chorePreparationContext.parse(result.body),
      prior = owner;
    if (
      data.owner.userId !== identity.userId ||
      data.owner.familyId !== identity.familyId ||
      (prior &&
        (data.owner.userId !== prior.userId ||
          data.owner.familyId !== prior.familyId ||
          data.owner.generation !== prior.generation))
    )
      return { kind: "retired" };
    owner ??= data.owner;
    remember(owner);
    if (data.state === "paused") return { kind: "skip" };
    for (const [id, value] of Object.entries(data.backlinks))
      if (allowed.has(id)) backlinks[id] = value;
    for (const [id, value] of Object.entries(data.origins))
      if (allowed.has(id)) origins[id] = value;
    for (const [id, value] of Object.entries(data.ownContext))
      if (allowed.has(id)) ownContext[id] = value;
  }
  return { kind: "read", backlinks, origins, ownContext };
}
/** Separate personal projection, never part of a Chore/shared/offline DTO.
 * Initial and later history windows use the same person/generation boundary.
 * Parent references and child/teen own-task titles remain separate projections.
 */
export function useChorePreparationContext(
  identity: Identity | undefined,
  choreIds: string[],
  active = true,
): Pick<ChorePreparationContext, "backlinks" | "origins" | "ownContext"> {
  const signature = JSON.stringify([...new Set(choreIds)].sort()),
    scope = JSON.stringify(identity ?? null);
  const [initial] = React.useState(scope);
  const owner = React.useRef<Owner | null>(null),
    retired = React.useRef(false);
  const [retiredShown, setRetiredShown] = React.useState(false);
  const [projection, setProjection] = React.useState<{
    scope: string;
    signature: string;
    backlinks: ChorePreparationContext["backlinks"];
    origins: ChorePreparationContext["origins"];
    ownContext: ChorePreparationContext["ownContext"];
  } | null>(null);
  const epoch = React.useRef(0),
    request = React.useRef<AbortController | null>(null);
  const latest = React.useRef({ identity, signature, scope, active });
  React.useLayoutEffect(() => {
    latest.current = { identity, signature, scope, active };
  });
  // A changed person/namespace retires this projection for good.
  if (scope !== initial && !retiredShown) setRetiredShown(true);
  // New inputs never show the previous window's projection.
  const [requested, setRequested] = React.useState({
    scope,
    signature,
    active,
  });
  if (
    requested.scope !== scope ||
    requested.signature !== signature ||
    requested.active !== active
  ) {
    setRequested({ scope, signature, active });
    setProjection(null);
  }
  const abort = React.useCallback(() => {
    epoch.current++;
    request.current?.abort();
    request.current = null;
  }, []);
  const clear = React.useCallback(() => {
    abort();
    setProjection(null);
  }, [abort]);
  const apply = React.useCallback(
    (
      expected: { scope: string; signature: string },
      controller: AbortController,
      result: ContextRead | null,
    ) => {
      if (request.current === controller) request.current = null;
      if (!result || result.kind === "skip") return;
      if (result.kind === "retired") {
        retired.current = true;
        setRetiredShown(true);
        return;
      }
      setProjection({
        scope: expected.scope,
        signature: expected.signature,
        backlinks: result.backlinks,
        origins: result.origins,
        ownContext: result.ownContext,
      });
    },
    [],
  );
  /** Starts a read without touching state; callers clear the projection. */
  const start = React.useCallback(() => {
    abort();
    const expected = latest.current;
    if (
      retired.current ||
      !expected.active ||
      !expected.identity ||
      !personal()
    )
      return;
    if (expected.scope !== initial) {
      retired.current = true;
      return;
    }
    const ids = JSON.parse(expected.signature) as string[];
    if (!ids.length) return;
    const token = epoch.current,
      controller = new AbortController();
    request.current = controller;
    const current = () =>
      epoch.current === token &&
      !controller.signal.aborted &&
      personal() &&
      latest.current.active &&
      latest.current.scope === expected.scope &&
      latest.current.signature === expected.signature;
    void readPreparationContext(
      ids,
      expected.identity,
      owner.current,
      (seen) => {
        owner.current ??= seen;
      },
      controller.signal,
      current,
    )
      .then((result) => (result.kind !== "read" || current() ? result : null))
      /* Optional context never blocks canonical chore editing/completion. */
      .catch(() => null)
      .then((result) => apply(expected, controller, result));
  }, [abort, apply, initial]);
  const refresh = React.useCallback(() => {
    setProjection(null);
    start();
  }, [start]);
  React.useEffect(() => {
    start();
    return abort;
  }, [scope, signature, active, start, abort]);
  React.useEffect(() => {
    const visibility = () => {
      if (document.visibilityState === "hidden") clear();
      else refresh();
    };
    window.addEventListener("blur", clear);
    window.addEventListener("storage", clear);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("storage", clear);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [clear, refresh]);
  return active &&
    !retiredShown &&
    personal() &&
    projection?.scope === scope &&
    projection.signature === signature
    ? {
        backlinks: projection.backlinks,
        origins: projection.origins,
        ownContext: projection.ownContext,
      }
    : { backlinks: {}, origins: {}, ownContext: {} };
}
