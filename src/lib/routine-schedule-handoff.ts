import { ROUTINE_SCHEDULE_READY_ENV } from "@/lib/routine-schedule-gates";
export async function readRoutineScheduleHandoff(
  familyId: string,
  kind: "stack" | "chore",
  id: string,
): Promise<string | null> {
  if (process.env[ROUTINE_SCHEDULE_READY_ENV] !== "1" || !id || id.length > 128)
    return null;
  const { readD1RoutineScheduleHandoff } = await import("@/lib/cloudflare/routine-schedule-handoff");
  return readD1RoutineScheduleHandoff(familyId, kind, id);
}
