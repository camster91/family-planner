// Provider registry (#264). Tests inject fakes instead of these.

import type { Provider } from "./config";
import type { HttpDeps } from "./http";
import { createGoogleAdapter, createGoogleOAuth } from "./google";
import { createICloudAdapter } from "./icloud";
import { createMicrosoftAdapter, createMicrosoftOAuth } from "./microsoft";
import { OAuthGrantError, type CalendarProviderAdapter, type OAuthClient } from "./types";

export function adapterFor(
  provider: Provider,
  deps: HttpDeps = {},
): CalendarProviderAdapter {
  if (provider === "icloud") return createICloudAdapter(deps);
  return provider === "google"
    ? createGoogleAdapter(deps)
    : createMicrosoftAdapter(deps);
}

/**
 * iCloud has no OAuth: credentials are an Apple ID and an app-specific
 * password (icloud-credentials.ts). This client exists so the engines can
 * treat every provider alike: there is nothing to refresh (a rejected
 * password means "reconnect") and nothing to revoke (the member revokes the
 * app-specific password at appleid.apple.com; disconnect deletes our copy).
 */
export function createICloudOAuth(): OAuthClient {
  return {
    provider: "icloud",
    scopes: [],
    authorizeUrl() {
      throw new Error("iCloud does not use OAuth");
    },
    async exchangeCode() {
      throw new OAuthGrantError();
    },
    async refresh() {
      throw new OAuthGrantError();
    },
    hasRequiredScopes() {
      return true;
    },
    async revoke() {},
  };
}

export function oauthFor(provider: Provider, deps: HttpDeps = {}): OAuthClient {
  if (provider === "icloud") return createICloudOAuth();
  return provider === "google"
    ? createGoogleOAuth(deps)
    : createMicrosoftOAuth(deps);
}
