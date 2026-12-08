import { type EffectResult } from "@/lib/idempotency";
export const ROUTINE_SCHEDULE_ACTION = "routine.schedule.v1";
import {
  ROUTINE_SCHEDULE_WRITE_ENV,
  ROUTINE_SCHEDULE_READY_ENV,
} from "@/lib/routine-schedule-gates";
export {
  ROUTINE_SCHEDULE_WRITE_ENV,
  ROUTINE_SCHEDULE_READY_ENV,
} from "@/lib/routine-schedule-gates";
export type RoutineScheduleActor = {
  userId: string;
  familyId: string;
  tokenVersion: number;
  memberProtocol?: 1 | 2;
};

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
const fail = (status: number, code: string): EffectResult => ({
  status,
  body: { error: { code } },
});

/** Translate only this coordinator's refusals after the transaction has rolled back. */
export function routineScheduleFailure(error: unknown): EffectResult | null {
  return error instanceof Refusal ? fail(error.status, error.code) : null;
}
