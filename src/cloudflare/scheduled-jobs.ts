// Cloudflare cron triggers call the Worker's `scheduled` handler, not an HTTP
// route. This turns each trigger into one request to the existing cron route,
// sent through the same compute pool as public traffic, so the route keeps its
// own secret check and runs exactly the code it runs when called by hand. The
// secret is CRON_SECRET, or one derived from JWT_SECRET when that is unset.
//
// Only /api/cron/recurring-chores is scheduled. It creates the day's recurring
// chores and does the retention clean-up the privacy page promises (legacy
// page-visit rows after 90 days, expired rate-limit rows). When the Worker
// variable CALENDAR_AUTO_SYNC_ENABLED is exactly "1" (off by default) the same
// route also syncs stale calendar connections. The morning-summary
// route sends email and stays unscheduled until the owner decides otherwise.

import { scheduledJobSecret } from "../lib/scheduled-job-secret";

export const SCHEDULED_CRON_PATH = "/api/cron/recurring-chores";

export type ScheduledJobsEnvironment = {
  CRON_SECRET?: string;
  JWT_SECRET?: string;
  NEXT_PUBLIC_APP_URL?: string;
};

export type ScheduledRouter<Env> = {
  fetch(request: Request, env: Env): Promise<Response>;
};

export type ScheduledLog = (
  level: "info" | "warn",
  event: string,
  fields: Record<string, unknown>,
) => void;

const defaultLog: ScheduledLog = (level, event, fields) => {
  const line = JSON.stringify({ level, event, ...fields });
  if (level === "warn") console.warn(line);
  else console.log(line);
};

/** The origin the cron request is addressed to; never a client-supplied value. */
export function scheduledOrigin(env: ScheduledJobsEnvironment): string {
  try {
    const url = new URL(env.NEXT_PUBLIC_APP_URL ?? "");
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    // fall through
  }
  return "https://herewoven.com";
}

export async function runScheduledJobs<Env extends ScheduledJobsEnvironment>(
  router: ScheduledRouter<Env>,
  env: Env,
  log: ScheduledLog = defaultLog,
): Promise<{ ran: boolean; status?: number }> {
  const secret = scheduledJobSecret(env);
  if (!secret) {
    // Fail closed and quietly: the route would answer 500 without a secret.
    log("warn", "scheduled_jobs.skipped", { reason: "cron_secret_unset" });
    return { ran: false };
  }

  const request = new Request(`${scheduledOrigin(env)}${SCHEDULED_CRON_PATH}`, {
    method: "POST",
    headers: { "x-cron-secret": secret, "content-type": "application/json" },
    body: "{}",
  });

  let response: Response;
  try {
    response = await router.fetch(request, env);
  } catch (error) {
    log("warn", "scheduled_jobs.failed", {
      path: SCHEDULED_CRON_PATH,
      error: error instanceof Error ? error.name : "unknown",
    });
    return { ran: true };
  }
  // Drain the body so the pooled request finishes cleanly; never log it.
  await response.body?.cancel().catch(() => undefined);
  log(response.ok ? "info" : "warn", "scheduled_jobs.finished", {
    path: SCHEDULED_CRON_PATH,
    status: response.status,
  });
  return { ran: true, status: response.status };
}
