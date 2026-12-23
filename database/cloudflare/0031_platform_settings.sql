-- The app owner's page: service keys, the sample household for app-store
-- reviewers, and what each connected AI app may reach.
--
-- * PlatformOwner: who runs this Herewoven (not a household role). Starts as
--   the oldest confirmed parent account, once. On a new, empty database there
--   is no owner until a row is added by hand.
-- * PlatformSetting: values the owner saved in the app. Every value is
--   AES-256-GCM ciphertext bound to its key (src/lib/platform-settings.ts).
-- * McpDirectoryConnection: connections made at the address in Claude's and
--   ChatGPT's app directories, which reach the everyday tools only. One not
--   listed here was made with the address in Settings and has the full set.
--
-- Only adds tables; nothing that exists is changed.
CREATE TABLE "PlatformOwner" (
    "user_id" TEXT NOT NULL PRIMARY KEY,
    "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    CONSTRAINT "PlatformOwner_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "PlatformOwner" ("user_id")
SELECT "id" FROM "User" WHERE "role" = 'parent' AND "email_verified" = 1 ORDER BY "created_at", "id" LIMIT 1;

CREATE TABLE "PlatformSetting" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value_enc" TEXT NOT NULL,
    "updated_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE TABLE "McpDirectoryConnection" (
    "connection_id" TEXT NOT NULL PRIMARY KEY,
    CONSTRAINT "McpDirectoryConnection_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "McpConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
