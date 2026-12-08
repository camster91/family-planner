export type ImportAuthority = {
  familyId: string;
  startedBy: string;
  /** HTTP callers bind the originally verified session generation. */
  sessionVersion?: number;
  mappedUserIds?: readonly string[];
};
export class ImportSessionChangedError extends Error {
  constructor() {
    super("Import session changed");
    this.name = "ImportSessionChangedError";
  }
}
