-- Kids' paid jobs, payday and three jars (allowance feature).
--
-- * Chore.kind: 'family' (unpaid, expected; every existing row and the
--   default) or 'paid' (a posted paid job). Chore.price_cents is the job's
--   price in cents CAD from the one shared price list (25, 50 or 100). A
--   family job has no price (NULL or 0).
-- * A paid job earns money only once a parent approves it (status
--   'verified'). Sent back (verify reject / Undo) puts it back to 'pending'
--   and earns nothing; there is no partial pay.
-- * Payday: one row per payout to one kid (account). total_cents is the sum
--   of that kid's approved, not-yet-paid jobs at that moment; the parent
--   splits it across the Spend / Save / Share jars (the three parts must add
--   up to the total). Chore.payday_id marks a job as paid out, so the unpaid
--   total resets to zero.
-- * Jar balances are not stored separately: a kid's jar balance is the sum of
--   that jar's part over the kid's Payday rows. One source, no drift.
-- * Family.payday_weekday: the household's payday (0 = Sunday ... 6 =
--   Saturday), default Sunday. It only labels the week; nothing is scheduled.
--
-- No caps of any kind. Additive and forward-only: existing chores become
-- family jobs with no price, so nothing they do changes.

CREATE TABLE "Payday" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "family_id" TEXT NOT NULL,
    "kid_id" TEXT NOT NULL,
    "total_cents" INTEGER NOT NULL CHECK (typeof("total_cents")='integer' AND "total_cents" > 0),
    "spend_cents" INTEGER NOT NULL CHECK (typeof("spend_cents")='integer' AND "spend_cents" >= 0),
    "save_cents" INTEGER NOT NULL CHECK (typeof("save_cents")='integer' AND "save_cents" >= 0),
    "share_cents" INTEGER NOT NULL CHECK (typeof("share_cents")='integer' AND "share_cents" >= 0),
    "paid_by" TEXT,
    "paid_at" INTEGER NOT NULL CHECK (typeof("paid_at")='integer'),
    "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) CHECK (typeof("created_at")='integer'),
    CHECK ("spend_cents" + "save_cents" + "share_cents" = "total_cents"),
    CONSTRAINT "Payday_family_id_fkey" FOREIGN KEY ("family_id") REFERENCES "Family" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Payday_kid_id_fkey" FOREIGN KEY ("kid_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Payday_paid_by_fkey" FOREIGN KEY ("paid_by") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "Payday_family_id_kid_id_paid_at_idx" ON "Payday" ("family_id", "kid_id", "paid_at");

ALTER TABLE "Chore" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'family' CHECK ("kind" IN ('family', 'paid'));
ALTER TABLE "Chore" ADD COLUMN "price_cents" INTEGER CHECK ("price_cents" IS NULL OR (typeof("price_cents")='integer' AND "price_cents" >= 0));
ALTER TABLE "Chore" ADD COLUMN "payday_id" TEXT REFERENCES "Payday" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Chore_family_id_kind_assigned_to_status_idx" ON "Chore" ("family_id", "kind", "assigned_to", "status");
CREATE INDEX "Chore_payday_id_idx" ON "Chore" ("payday_id");

ALTER TABLE "Family" ADD COLUMN "payday_weekday" INTEGER NOT NULL DEFAULT 0 CHECK (typeof("payday_weekday")='integer' AND "payday_weekday" BETWEEN 0 AND 6);

-- A paid job has a positive price; a family job has none. A row is never
-- created already paid out.
CREATE TRIGGER "Chore_paid_job_insert" BEFORE INSERT ON "Chore"
WHEN (NEW."kind" = 'paid' AND (NEW."price_cents" IS NULL OR NEW."price_cents" <= 0))
  OR (NEW."kind" = 'family' AND COALESCE(NEW."price_cents", 0) <> 0)
  OR NEW."payday_id" IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'Invalid paid job'); END;

-- After approval a job's kind and price are history: they cannot change, so
-- earnings and past paydays never move. Only an approved paid job can be paid
-- out, and a payout never moves to another payday. (payday_id may only
-- become NULL through the foreign key when its Payday row is deleted, which
-- happens only when the kid's account or the household is deleted.)
CREATE TRIGGER "Chore_paid_job_update" BEFORE UPDATE ON "Chore"
WHEN (NEW."kind" = 'paid' AND (NEW."price_cents" IS NULL OR NEW."price_cents" <= 0))
  OR (NEW."kind" = 'family' AND COALESCE(NEW."price_cents", 0) <> 0)
  OR (OLD."status" = 'verified' AND (NEW."kind" IS NOT OLD."kind" OR NEW."price_cents" IS NOT OLD."price_cents"))
  OR (OLD."payday_id" IS NOT NULL AND NEW."payday_id" IS NOT NULL AND NEW."payday_id" IS NOT OLD."payday_id")
  OR (OLD."payday_id" IS NULL AND NEW."payday_id" IS NOT NULL AND (NEW."kind" <> 'paid' OR NEW."status" <> 'verified'))
BEGIN SELECT RAISE(ABORT, 'Invalid paid job change'); END;
