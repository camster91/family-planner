import { type EffectResult } from "@/lib/idempotency";
import {
  ResponsibilityError
} from "@/lib/responsibility";

/** Canonical permission errors have no names/target details; unknown outcomes must retain the request. */
export function responsibilityFailure(error: unknown): EffectResult {
  const code =
    error instanceof ResponsibilityError ? error.code : "UNAVAILABLE";
  return {
    status:
      code === "UNAUTHORIZED"
        ? 401
        : code === "FORBIDDEN"
          ? 403
          : code === "NOT_FOUND"
            ? 404
            : [
                  "CONFLICT",
                  "DUPLICATE_SUBJECT",
                  "NO_OWNER",
                  "SUBJECT_UNAVAILABLE",
                ].includes(code)
              ? 409
              : 503,
    body: {
      error: {
        code: `RESPONSIBILITY_${code}`,
        message:
          "Keep the saved request and review its current state before continuing.",
      },
    },
  };
}
