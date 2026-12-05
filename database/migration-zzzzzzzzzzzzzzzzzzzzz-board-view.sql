-- Fridge board view (calendar-first fridge). PostgreSQL equivalent of
-- database/cloudflare/0026_board_view.sql. Expand-only: one display setting on
-- Family, default 'cards', so existing households and older code keep the
-- tile grid.
BEGIN;
ALTER TABLE "Family" ADD COLUMN IF NOT EXISTS "board_view" TEXT NOT NULL DEFAULT 'cards';
-- Prisma does not model CHECK constraints.
ALTER TABLE "Family" DROP CONSTRAINT IF EXISTS "Family_board_view_check";
ALTER TABLE "Family" ADD CONSTRAINT "Family_board_view_check"
  CHECK ("board_view" IN ('cards','people'));
COMMIT;
