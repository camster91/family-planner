export class RoutineScheduleLegacyWriteError extends Error {
  readonly code = "ROUTINE_SCHEDULE_EDITOR_REQUIRED";
  constructor() {
    super("Open the routine schedule editor to change this series.");
  }
}
