-- Calendar sync health. PostgreSQL equivalent of
-- database/cloudflare/0027_calendar_sync_health.sql. Expand-only: three
-- columns on CalendarConnection (last success time, failures in a row, last
-- failure code). Idempotent; the backfill only touches rows not yet filled.
BEGIN;
ALTER TABLE "CalendarConnection" ADD COLUMN IF NOT EXISTS "last_success_at" TIMESTAMP(3);
ALTER TABLE "CalendarConnection" ADD COLUMN IF NOT EXISTS "failure_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "CalendarConnection" ADD COLUMN IF NOT EXISTS "last_error_code" TEXT;
-- Prisma does not model CHECK constraints.
ALTER TABLE "CalendarConnection" DROP CONSTRAINT IF EXISTS "CalendarConnection_failure_count_check";
ALTER TABLE "CalendarConnection" ADD CONSTRAINT "CalendarConnection_failure_count_check"
  CHECK ("failure_count" >= 0);
UPDATE "CalendarConnection" SET "last_success_at"="last_synced_at"
  WHERE "status"='ok' AND "last_success_at" IS NULL;
UPDATE "CalendarConnection" SET "failure_count"=1,
  "last_error_code"=CASE
    WHEN "status"='reauth_required' AND "last_error" LIKE '%allow access%' THEN 'reauth_scope'
    WHEN "status"='reauth_required' THEN 'reauth'
    WHEN "last_error" LIKE 'The calendar provider is busy%' THEN 'rate_limited'
    WHEN "last_error" LIKE 'Could not reach%' THEN 'network'
    WHEN "last_error" LIKE '%took too long%' THEN 'timeout'
    WHEN "last_error" LIKE '%too many changes%' THEN 'too_large'
    WHEN "last_error" LIKE '%can no longer be reached%' THEN 'calendar_gone'
    WHEN "last_error" LIKE '%provider is not available%' THEN 'not_configured'
    ELSE 'unknown' END
  WHERE "status" IN ('error','reauth_required') AND "last_error_code" IS NULL;
COMMIT;
