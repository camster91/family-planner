-- Fridge board view (calendar-first fridge). Additive: one display setting on
-- Family. Default 'cards', so every existing household and every older reader
-- keeps the tile grid; 'people' shows one column per person.
ALTER TABLE "Family" ADD COLUMN "board_view" TEXT NOT NULL DEFAULT 'cards' CHECK ("board_view" IN ('cards','people'));
