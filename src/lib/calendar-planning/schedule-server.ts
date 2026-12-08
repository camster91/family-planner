import { type EffectResult } from "@/lib/idempotency";
import {
  ScheduleReviewError
} from "./conflict-review";

export function scheduleFailure(error: unknown): EffectResult {
  const code =
    error instanceof ScheduleReviewError ? error.code : "UNAVAILABLE";
  return {
    status:
      code === "UNAUTHORIZED"
        ? 401
        : code === "FORBIDDEN"
          ? 403
          : code === "MISSING"
            ? 404
            : ["STALE", "EXPIRED"].includes(code)
              ? 409
              : ["INVALID", "INVALID_WINDOW"].includes(code)
                ? 400
                : 503,
    body: {
      error: {
        code: `SCHEDULE_REVIEW_${code}`,
        message:
          "Keep the saved request and check its current state before continuing.",
      },
    },
  };
}
