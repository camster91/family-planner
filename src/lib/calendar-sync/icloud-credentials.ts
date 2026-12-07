// iCloud credentials at rest (two-way iCloud sync).
//
// iCloud has no OAuth for calendars: CalDAV takes the Apple ID and an
// app-specific password (made at appleid.apple.com), sent as HTTP Basic auth.
// They are stored in CalendarConnection.access_token_enc, encrypted with
// secret-box.ts (AES-256-GCM, key derived from JWT_SECRET: the mechanism that
// already protects ICS subscription URLs and the AI key, so no new secret has
// to be set in Cloudflare). Additional authenticated data binds the value to
// the household and the connecting member, so a ciphertext copied to another
// row does not decrypt. Plaintext is never logged, returned or sent to the
// browser. Disconnect deletes the row; a 401 from iCloud clears the column.
//
// Only app-specific passwords are accepted (four groups of four letters).
// A normal Apple ID password would not work over CalDAV with two-factor
// authentication anyway, and the app should never hold it.

import { decryptSecret, encryptSecret } from "@/lib/secret-box";

export interface ICloudCredentials {
  appleId: string;
  password: string;
}

export const icloudAad = (familyId: string, userId: string) =>
  `icloud:${familyId}:${userId}`;

const APPLE_ID_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const APP_PASSWORD_RE = /^([a-z]{4})-?([a-z]{4})-?([a-z]{4})-?([a-z]{4})$/;

/** Trimmed, lower-cased Apple ID email, or null when it is not an email. */
export function normaliseAppleId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  return value.length <= 254 && APPLE_ID_RE.test(value) ? value : null;
}

/** "abcd-efgh-ijkl-mnop" (spaces and dashes optional), or null. */
export function normaliseAppPassword(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = APP_PASSWORD_RE.exec(raw.replace(/\s+/g, "").toLowerCase());
  return m ? `${m[1]}-${m[2]}-${m[3]}-${m[4]}` : null;
}

export function sealICloudCredentials(
  creds: ICloudCredentials,
  familyId: string,
  userId: string,
): string {
  return encryptSecret(
    JSON.stringify({ a: creds.appleId, p: creds.password }),
    icloudAad(familyId, userId),
  );
}

/** Null when missing, tampered, for another household/member, or malformed. */
export function openICloudCredentials(
  stored: string | null | undefined,
  familyId: string,
  userId: string,
): ICloudCredentials | null {
  let plain: string | null;
  try {
    plain = decryptSecret(stored, icloudAad(familyId, userId));
  } catch {
    return null; // JWT_SECRET missing
  }
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as { a?: unknown; p?: unknown };
    if (typeof parsed.a !== "string" || typeof parsed.p !== "string") return null;
    return { appleId: parsed.a, password: parsed.p };
  } catch {
    return null;
  }
}

/** The Authorization header value the CalDAV adapter uses as its "token". */
export function basicAuthorization(creds: ICloudCredentials): string {
  return `Basic ${Buffer.from(`${creds.appleId}:${creds.password}`, "utf8").toString("base64")}`;
}
