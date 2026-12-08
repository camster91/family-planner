/**
 * The household's "Smart helpers (AI)" switch (#144). Off by default: no row
 * means off. Parents change it; the cap is not parent-editable because it
 * bounds the app's own spend (default $2 a month). A database without the
 * table reads as "off", never as an error that turns AI on.
 */
import type { D1Store } from "@/lib/cloudflare/database";
import { MANAGED_AI_JOBS } from "./registry";

export const DEFAULT_MONTHLY_CAP_MICROUSD = "2000000";

export interface HouseholdAiSetting {
  enabled: boolean;
  monthlyCapMicrousd: string;
  revision: number;
}

export const DEFAULT_HOUSEHOLD_AI_SETTING: HouseholdAiSetting = {
  enabled: false,
  monthlyCapMicrousd: DEFAULT_MONTHLY_CAP_MICROUSD,
  revision: 0,
};

export class HouseholdAiSettingError extends Error {
  constructor(
    readonly code:
      "AI_SETTING_UNAVAILABLE" | "AI_SETTING_CONFLICT" | "AI_SETTING_FORBIDDEN",
    readonly status: number,
  ) {
    super(code);
    this.name = "HouseholdAiSettingError";
  }
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const jobList = MANAGED_AI_JOBS.map((job) => `'${job}'`).join(",");

/** Current switch. A missing table or row is "off". */
export async function readHouseholdAiSetting(
  db: D1Store,
  familyId: string,
): Promise<HouseholdAiSetting> {
  try {
    const row = await db
      .withSession("first-primary")
      .prepare(
        `SELECT smart_helpers_enabled,monthly_cap_microusd,revision FROM "HouseholdAiSetting" WHERE family_id=?1`,
      )
      .bind(familyId)
      .first<{
        smart_helpers_enabled: number;
        monthly_cap_microusd: number;
        revision: number;
      }>();
    return row
      ? {
          enabled: row.smart_helpers_enabled === 1,
          monthlyCapMicrousd: String(row.monthly_cap_microusd),
          revision: row.revision,
        }
      : { ...DEFAULT_HOUSEHOLD_AI_SETTING };
  } catch {
    // Not migrated yet (or unreadable): treat as off.
    return { ...DEFAULT_HOUSEHOLD_AI_SETTING };
  }
}

/** This month's app-held AI spend for the household (settled estimate, else reservation). */
export async function readManagedAiMonthSpend(
  db: D1Store,
  familyId: string,
  now = new Date(),
): Promise<string> {
  const month = monthStart(now);
  try {
    const row = await db
      .withSession("first-primary")
      .prepare(
        `SELECT CAST(COALESCE(SUM(COALESCE(estimated_microusd,reserved_microusd,0)),0) AS INTEGER) AS spent
         FROM "AiUsageRequest" WHERE family_id=?1 AND created_at>=?2 AND job IN (${jobList})`,
      )
      .bind(familyId, month.getTime())
      .first<{ spent: number }>();
    return String(row?.spent ?? 0);
  } catch {
    return "0";
  }
}

/**
 * Parent-only write with lost-update protection. The SQL itself re-checks
 * that the actor is a current parent of this household (role, household and
 * session generation), so a demoted or moved account cannot flip the switch.
 */
export async function writeHouseholdAiSetting(
  db: D1Store,
  actor: { userId: string; familyId: string; generation: number },
  enabled: boolean,
  expectedRevision: number,
): Promise<HouseholdAiSetting> {
  const session = db.withSession("first-primary");
  const parent = `EXISTS (SELECT 1 FROM "User" u WHERE u.id=?2 AND u.family_id=?1 AND u.role='parent' AND u.token_version=?3)`;
  let row: {
    smart_helpers_enabled: number;
    monthly_cap_microusd: number;
    revision: number;
  } | null;
  try {
    row =
      expectedRevision === 0
        ? await session
            .prepare(
              `INSERT INTO "HouseholdAiSetting"(family_id,smart_helpers_enabled,revision,updated_at)
               SELECT ?1,?4,1,?5 WHERE ${parent}
               ON CONFLICT(family_id) DO UPDATE SET smart_helpers_enabled=excluded.smart_helpers_enabled,
                 revision="HouseholdAiSetting".revision+1,updated_at=excluded.updated_at
               WHERE "HouseholdAiSetting".revision=0
               RETURNING smart_helpers_enabled,monthly_cap_microusd,revision`,
            )
            .bind(
              actor.familyId,
              actor.userId,
              actor.generation,
              enabled ? 1 : 0,
              Date.now(),
            )
            .first()
        : await session
            .prepare(
              `UPDATE "HouseholdAiSetting" SET smart_helpers_enabled=?4,revision=revision+1,updated_at=?5
               WHERE family_id=?1 AND revision=?6 AND ${parent}
               RETURNING smart_helpers_enabled,monthly_cap_microusd,revision`,
            )
            .bind(
              actor.familyId,
              actor.userId,
              actor.generation,
              enabled ? 1 : 0,
              Date.now(),
              expectedRevision,
            )
            .first();
  } catch {
    throw new HouseholdAiSettingError("AI_SETTING_UNAVAILABLE", 503);
  }
  if (!row) {
    const parentRow = await session
      .prepare(
        `SELECT 1 AS ok FROM "User" u WHERE u.id=?2 AND u.family_id=?1 AND u.role='parent' AND u.token_version=?3`,
      )
      .bind(actor.familyId, actor.userId, actor.generation)
      .first<{ ok: number }>();
    if (!parentRow)
      throw new HouseholdAiSettingError("AI_SETTING_FORBIDDEN", 403);
    throw new HouseholdAiSettingError("AI_SETTING_CONFLICT", 409);
  }
  return {
    enabled: row.smart_helpers_enabled === 1,
    monthlyCapMicrousd: String(row.monthly_cap_microusd),
    revision: row.revision,
  };
}
