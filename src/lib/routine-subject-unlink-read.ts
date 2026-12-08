import {
  type RoutineSubjectUnlinkBatch,
} from "@/lib/routine-subject-unlink";
export const ROUTINE_UNLINK_MAX_DEFINITION_BYTES = 64 * 1024;
export const ROUTINE_UNLINK_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
export type RoutineSubjectUnlinkPreparation =
  | RoutineSubjectUnlinkBatch
  | { kind: "held"; reason: "storage-unavailable" | "definition-budget" | "invalid-inventory" | "inventory-changed" };
