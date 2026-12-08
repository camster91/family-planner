import { z } from "zod";
import { type EffectResult } from "@/lib/idempotency";
import {
  EventPreparationError
} from "./contract";

export function preparationFailure(error: unknown): EffectResult {
  const code =
    error instanceof EventPreparationError
      ? error.code
      : error instanceof z.ZodError
        ? "INVALID"
        : "UNAVAILABLE";
  return {
    status:
      code === "UNAUTHORIZED"
        ? 401
        : code === "FORBIDDEN"
          ? 403
          : code === "NOT_FOUND"
            ? 404
            : code === "INVALID"
              ? 400
              : ["UNAVAILABLE", "UNSUPPORTED"].includes(code)
                ? 503
                : 409,
    body: {
      error: {
        code: `EVENT_PREPARATION_${code}`,
        message:
          "Keep the saved request and review the current event and tasks before continuing.",
      },
    },
  };
}
