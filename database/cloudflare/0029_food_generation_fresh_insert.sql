-- Food-source identities are never reused on insert (D1/PostgreSQL parity).
-- PostgreSQL's herewoven_food_source_version trigger replaces any
-- food_generation an INSERT supplies with a fresh UUID, so a new row can
-- never carry an identity an earlier review or proof was built against.
-- On D1 the insert triggers only bounded food_epoch, so a raw insert could
-- supply an old generation (e.g. re-insert a deleted row with its id and
-- generation and revive a stale proof).
--
-- SQLite cannot rewrite NEW in a BEFORE trigger, and the D1 recipe writer
-- deliberately supplies a fresh server UUID and returns it in its receipt, so
-- D1 refuses instead of replacing: an insert whose food_generation is live on
-- another row of the same table, or belonged to a deleted row, aborts.
-- Deleted rows' generations (random UUIDs, no household data) are kept in
-- "FoodGenerationRetired". Server writers use fresh random UUIDs or the
-- column default, so they are unaffected. Additive; existing rows unchanged.
CREATE TABLE "FoodGenerationRetired" (
    "generation" TEXT NOT NULL PRIMARY KEY
) WITHOUT ROWID;

CREATE INDEX "Family_food_generation_idx" ON "Family"("food_generation");
CREATE TRIGGER "Family_food_generation_fresh_insert" BEFORE INSERT ON "Family"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "Family" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'Family food source identity reused'); END;
CREATE TRIGGER "Family_food_generation_retire" AFTER DELETE ON "Family"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "User_food_generation_idx" ON "User"("food_generation");
CREATE TRIGGER "User_food_generation_fresh_insert" BEFORE INSERT ON "User"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "User" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'User food source identity reused'); END;
CREATE TRIGGER "User_food_generation_retire" AFTER DELETE ON "User"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "Recipe_food_generation_idx" ON "Recipe"("food_generation");
CREATE TRIGGER "Recipe_food_generation_fresh_insert" BEFORE INSERT ON "Recipe"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "Recipe" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'Recipe food source identity reused'); END;
CREATE TRIGGER "Recipe_food_generation_retire" AFTER DELETE ON "Recipe"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "RecipeIngredient_food_generation_idx" ON "RecipeIngredient"("food_generation");
CREATE TRIGGER "RecipeIngredient_food_generation_fresh_insert" BEFORE INSERT ON "RecipeIngredient"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "RecipeIngredient" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'RecipeIngredient food source identity reused'); END;
CREATE TRIGGER "RecipeIngredient_food_generation_retire" AFTER DELETE ON "RecipeIngredient"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "Ingredient_food_generation_idx" ON "Ingredient"("food_generation");
CREATE TRIGGER "Ingredient_food_generation_fresh_insert" BEFORE INSERT ON "Ingredient"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "Ingredient" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'Ingredient food source identity reused'); END;
CREATE TRIGGER "Ingredient_food_generation_retire" AFTER DELETE ON "Ingredient"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "InventoryItem_food_generation_idx" ON "InventoryItem"("food_generation");
CREATE TRIGGER "InventoryItem_food_generation_fresh_insert" BEFORE INSERT ON "InventoryItem"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "InventoryItem" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'InventoryItem food source identity reused'); END;
CREATE TRIGGER "InventoryItem_food_generation_retire" AFTER DELETE ON "InventoryItem"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "FamilyMeal_food_generation_idx" ON "FamilyMeal"("food_generation");
CREATE TRIGGER "FamilyMeal_food_generation_fresh_insert" BEFORE INSERT ON "FamilyMeal"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "FamilyMeal" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'FamilyMeal food source identity reused'); END;
CREATE TRIGGER "FamilyMeal_food_generation_retire" AFTER DELETE ON "FamilyMeal"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "MealPrepSession_food_generation_idx" ON "MealPrepSession"("food_generation");
CREATE TRIGGER "MealPrepSession_food_generation_fresh_insert" BEFORE INSERT ON "MealPrepSession"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "MealPrepSession" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'MealPrepSession food source identity reused'); END;
CREATE TRIGGER "MealPrepSession_food_generation_retire" AFTER DELETE ON "MealPrepSession"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "MealBatch_food_generation_idx" ON "MealBatch"("food_generation");
CREATE TRIGGER "MealBatch_food_generation_fresh_insert" BEFORE INSERT ON "MealBatch"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "MealBatch" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'MealBatch food source identity reused'); END;
CREATE TRIGGER "MealBatch_food_generation_retire" AFTER DELETE ON "MealBatch"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "MealBatchConsumption_food_generation_idx" ON "MealBatchConsumption"("food_generation");
CREATE TRIGGER "MealBatchConsumption_food_generation_fresh_insert" BEFORE INSERT ON "MealBatchConsumption"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "MealBatchConsumption" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'MealBatchConsumption food source identity reused'); END;
CREATE TRIGGER "MealBatchConsumption_food_generation_retire" AFTER DELETE ON "MealBatchConsumption"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;

CREATE INDEX "List_food_generation_idx" ON "List"("food_generation");
CREATE TRIGGER "List_food_generation_fresh_insert" BEFORE INSERT ON "List"
WHEN EXISTS (SELECT 1 FROM "FoodGenerationRetired" WHERE "generation"=NEW.food_generation)
  OR EXISTS (SELECT 1 FROM "List" WHERE food_generation=NEW.food_generation)
BEGIN SELECT RAISE(ABORT,'List food source identity reused'); END;
CREATE TRIGGER "List_food_generation_retire" AFTER DELETE ON "List"
BEGIN INSERT OR IGNORE INTO "FoodGenerationRetired"("generation") VALUES(OLD.food_generation); END;
