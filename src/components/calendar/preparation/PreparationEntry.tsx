"use client";
import * as React from "react";
import { isValidTimeZone } from "@/lib/calendar-import/timezone";
import { PreparationButton } from "./PreparationProvider";
import { useClientValue } from "@/components/ui/use-hydrated";
function localZone(): string | null {
  try {
    const value = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (isValidTimeZone(value)) return value;
  } catch {
    /* No guessed zone: canonical day cues need an explicit zone. */
  }
  return null;
}
/** Personal entry only; hydration chooses the same local zone used by Today.
 * No cached readiness/progress is inferred from the presence of a relationship. */
export function PreparationEntry({
  eventId,
  backlink = false,
}: {
  eventId: string;
  backlink?: boolean;
}) {
  const zone = useClientValue(localZone, null);
  return zone ? (
    <PreparationButton
      location={{ eventId, timeZone: zone }}
      backlink={backlink}
    />
  ) : null;
}
