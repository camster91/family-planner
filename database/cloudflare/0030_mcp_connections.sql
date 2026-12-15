-- AI app connections over MCP (Model Context Protocol).
--
-- A parent can connect an AI app (Claude, ChatGPT, any MCP client) to their
-- household with OAuth 2.1 + PKCE. These three tables hold that and nothing
-- else; the AI reaches household data only through the existing API routes,
-- with the same per-route authorization a signed-in parent has.
--
-- * McpOAuthClient: apps registered with Dynamic Client Registration
--   (RFC 7591). Public clients only (no client secret); no household data.
-- * McpOAuthCode: one-time authorization codes, stored as sha256 only,
--   valid for minutes, bound to the PKCE challenge and redirect URI.
-- * McpConnection: one row per connected app per parent. Access and refresh
--   tokens are stored as sha256 only (plaintext exists only in the token
--   response). `token_version` mirrors User.token_version at grant time, so a
--   password reset or change disconnects every AI app like every session.
--
-- Additive and forward-only. Deleting a user or household cascades.
CREATE TABLE "McpOAuthClient" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "redirect_uris" TEXT NOT NULL CHECK (json_valid("redirect_uris") AND json_type("redirect_uris")='array'),
    "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) CHECK (typeof("created_at")='integer')
);

CREATE TABLE "McpOAuthCode" (
    "code_hash" TEXT NOT NULL PRIMARY KEY,
    "client_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "token_version" INTEGER NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "resource" TEXT,
    "expires_at" INTEGER NOT NULL CHECK (typeof("expires_at")='integer'),
    "used_at" INTEGER,
    "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    CONSTRAINT "McpOAuthCode_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "McpOAuthClient" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "McpOAuthCode_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "McpOAuthCode_family_id_fkey" FOREIGN KEY ("family_id") REFERENCES "Family" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "McpOAuthCode_expires_at_idx" ON "McpOAuthCode"("expires_at");

CREATE TABLE "McpConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "client_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "token_version" INTEGER NOT NULL,
    "access_token_hash" TEXT NOT NULL UNIQUE,
    "access_expires_at" INTEGER NOT NULL CHECK (typeof("access_expires_at")='integer'),
    "refresh_token_hash" TEXT NOT NULL UNIQUE,
    "refresh_expires_at" INTEGER NOT NULL CHECK (typeof("refresh_expires_at")='integer'),
    "last_used_at" INTEGER,
    "revoked_at" INTEGER,
    "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    CONSTRAINT "McpConnection_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "McpOAuthClient" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "McpConnection_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "McpConnection_family_id_fkey" FOREIGN KEY ("family_id") REFERENCES "Family" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "McpConnection_user_id_revoked_at_idx" ON "McpConnection"("user_id", "revoked_at");
CREATE INDEX "McpConnection_family_id_idx" ON "McpConnection"("family_id");
