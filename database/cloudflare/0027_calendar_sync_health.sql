-- Calendar sync health. Additive: three columns on CalendarConnection so the
-- app can tell a parent when a connected calendar stops syncing, and the
-- owner can count failures. last_synced_at is set on every attempt (failed
-- ones too), so it cannot say when sync last worked.
--   last_success_at  when the last sync succeeded (epoch ms)
--   failure_count    failed syncs in a row; 0 after a success or reconnect
--   last_error_code  fixed code of the last failure (network, reauth, ...)
-- Defaults keep every existing row and every older writer valid.
ALTER TABLE "CalendarConnection" ADD COLUMN "last_success_at" INTEGER CHECK ("last_success_at" IS NULL OR typeof("last_success_at")='integer');
ALTER TABLE "CalendarConnection" ADD COLUMN "failure_count" INTEGER NOT NULL DEFAULT 0 CHECK ("failure_count" >= 0);
ALTER TABLE "CalendarConnection" ADD COLUMN "last_error_code" TEXT;
-- Backfill: a healthy connection last succeeded at its last attempt; a
-- failing one has failed at least once. Codes come from the stored message.
UPDATE "CalendarConnection" SET "last_success_at"="last_synced_at" WHERE "status"='ok';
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
  WHERE "status" IN ('error','reauth_required');
