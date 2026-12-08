export class DisplayPreferencesError extends Error {
  constructor(
    readonly code: "UNAUTHORIZED" | "FORBIDDEN" | "CONFLICT" | "UNSUPPORTED",
  ) {
    super(code);
  }
}
