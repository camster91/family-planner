"use client";

import * as React from "react";
import { useClientValue } from "@/components/ui/use-hydrated";
import { getPersonQueue } from "@/lib/person-queue-browser";
import type { OfflineQueue } from "@/lib/offline-queue";

/**
 * This person's browser queue, or null on the server and during hydration
 * (the queue lives in browser storage), so both renders match. The queue is
 * looked up once per person, not on every render.
 */
export function usePersonQueue(userId: string): OfflineQueue | null {
  const read = React.useMemo(() => {
    let queue: OfflineQueue | undefined;
    return () => (queue ??= getPersonQueue(userId));
  }, [userId]);
  return useClientValue(read, null);
}
