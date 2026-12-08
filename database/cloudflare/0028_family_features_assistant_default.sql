-- Family.features default without the "assistant" key (D1/PostgreSQL parity).
-- 0001 gave the column a default with no "assistant" key. "assistant" has
-- legacyDefault true (src/lib/features.ts), so a household inserted with the
-- column default read the assistant as ON, while PostgreSQL's default stores
-- "assistant":false. App writers always store a full feature blob, so only
-- raw inserts (fixtures, scripts, operators) were affected.
--
-- SQLite cannot change a column default without rebuilding "Family", so this
-- adds the missing key right after such an insert. It matches only the exact
-- 0001 default text, which no app writer produces (theirs include
-- "assistant"); every other stored blob is left as it is. Additive; existing
-- rows are not changed.
CREATE TRIGGER "Family_features_default_assistant"
AFTER INSERT ON "Family"
WHEN NEW."features" = '{"chores":true,"calendar":true,"lists":true,"family":true,"meals":true,"notes":false,"anniversaries":false,"rewards":false,"budget":false,"projects":false,"messages":false,"analytics":false,"wishlist":false,"emergency":true,"locations":false,"pickups":false,"allowance":false,"travel":false,"handoff":false,"sick-days":false,"gamification":false,"inventory":false}'
BEGIN
  UPDATE "Family" SET "features" = json_set("features", '$.assistant', json('false')) WHERE "id" = NEW."id";
END;
