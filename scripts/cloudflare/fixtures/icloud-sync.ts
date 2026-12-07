import type { D1Store } from "../../../src/lib/cloudflare/database";
import {
  clearD1CalendarConnection,
  commitD1CalendarConnection,
  readD1CalendarConnections,
  readD1CalendarConnectionSecret,
} from "../../../src/lib/cloudflare/calendar-connections";
import {
  listD1ConnectionCalendars,
  syncD1CalendarConnection,
} from "../../../src/lib/cloudflare/calendar-two-way-sync";
import { createICloudAdapter } from "../../../src/lib/calendar-sync/icloud";
import { createICloudOAuth } from "../../../src/lib/calendar-sync/providers";
import { sealICloudCredentials } from "../../../src/lib/calendar-sync/icloud-credentials";
import { getProviderConfig } from "../../../src/lib/calendar-sync/config";
import {
  ALLDAY_ICS,
  FAKE_APPLE_ID,
  FAKE_APP_PASSWORD,
  FAKE_CALENDAR_ID,
  FAKE_CALENDAR_PATH,
  FakeCalDav,
  SERIES_ICS,
  SINGLE_ICS,
  fakeAppPassword,
} from "../../../src/lib/calendar-sync/__tests__/fake-caldav";

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

/**
 * Two-way iCloud sync on real workerd/D1: the real CalDAV adapter (XML
 * reader + ical.js) against an in-memory iCloud, secret-box sealing, pull of
 * single / all-day / recurring events, If-Match pushes, local delete,
 * 401 -> reauth with the stored password cleared, and disconnect.
 */
export async function testICloudSync(db: D1Store) {
  process.env.JWT_SECRET = "fabricated-icloud-fixture-key-not-a-secret";
  process.env.FAMILY_ICLOUD_CALENDAR_SYNC_READY = "1";
  await db
    .prepare(
      `INSERT INTO "Family" (id,name,invite_code) VALUES ('icloud-family','Fixture household','icloud-code'),('icloud-foreign','Other household','icloud-other')`,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO "User" (id,email,name,family_id,role) VALUES
    ('icloud-parent','icloud-parent@example.test','Fixture parent','icloud-family','parent'),
    ('icloud-other','icloud-other@example.test','Other parent','icloud-foreign','parent')`,
    )
    .run();
  const actor = { userId: "icloud-parent", familyId: "icloud-family", role: "parent", generation: 0 };
  const foreign = { userId: "icloud-other", familyId: "icloud-foreign", role: "parent", generation: 0 };
  check(getProviderConfig("icloud"), "iCloud is on when the flag is 1");

  const sealed = sealICloudCredentials(
    { appleId: FAKE_APPLE_ID, password: FAKE_APP_PASSWORD },
    actor.familyId,
    actor.userId,
  );
  const commit = () =>
    commitD1CalendarConnection(
      actor,
      "icloud",
      { access_token_enc: sealed, refresh_token_enc: null, token_expires_at: null, status: "pending" },
      db,
    );
  check((await commit()) === "created", "iCloud connection created without a refresh token");
  check((await commit()) === "updated", "iCloud reconnect updates without a refresh token");
  const listed = await readD1CalendarConnections(actor, db);
  check(
    listed?.length === 1 &&
      listed[0].provider_label === "iCloud Calendar" &&
      !JSON.stringify(listed).includes("v1:") &&
      !JSON.stringify(listed).includes(FAKE_APP_PASSWORD),
    "connection list hides the sealed password",
  );
  check((await readD1CalendarConnections(foreign, db))?.length === 0, "foreign household sees nothing");
  const id = listed![0].id;
  const stored = await readD1CalendarConnectionSecret(actor, id, db);
  check(
    stored?.access_token_enc && !stored.access_token_enc.includes(FAKE_APP_PASSWORD),
    "password stored encrypted",
  );

  const server = new FakeCalDav({ "swim.ics": SINGLE_ICS, "bday.ics": ALLDAY_ICS, "piano.ics": SERIES_ICS });
  const deps = {
    database: db,
    now: new Date("2026-10-28T12:00:00Z"),
    adapterFor: () => createICloudAdapter({ fetchImpl: server.fetch, sleep: async () => undefined }),
    oauthFor: () => createICloudOAuth(),
  };
  const calendars = await listD1ConnectionCalendars(actor, id, deps);
  check(calendars?.some((c) => c.id === FAKE_CALENDAR_ID && c.canWrite), "CalDAV discovery on workerd");
  await db
    .prepare(`UPDATE "CalendarConnection" SET calendar_id=?1 WHERE id=?2`)
    .bind(FAKE_CALENDAR_ID, id)
    .run();

  const first = await syncD1CalendarConnection(actor, id, deps);
  check(first?.status === "ok" && first.pulled.created === 6, `pull imports 1 + 1 + 4 events: ${JSON.stringify(first)}`);
  const allDay = await db
    .prepare(`SELECT all_day FROM "Event" WHERE family_id='icloud-family' AND title=?1`)
    .bind("Grandma's birthday")
    .first<{ all_day: number }>();
  check(allDay?.all_day === 1, "iCloud all-day event stored as all-day");

  const unchanged = await syncD1CalendarConnection(actor, id, {
    ...deps,
    now: new Date("2026-10-28T12:01:00Z"),
  });
  check(
    unchanged?.status === "ok" && unchanged.pulled.created === 0 && unchanged.pulled.updated === 0,
    "unchanged ctag is a no-op",
  );

  // Local edit -> PUT with If-Match; local delete -> DELETE.
  const swim = await db
    .prepare(`SELECT id FROM "Event" WHERE family_id='icloud-family' AND title='Swimming & lunch'`)
    .first<{ id: string }>();
  await db
    .prepare(`UPDATE "Event" SET title='Swimming (moved)',updated_at=?2 WHERE id=?1`)
    .bind(swim!.id, Date.parse("2026-10-28T12:02:00Z"))
    .run();
  const bday = await db
    .prepare(`SELECT id FROM "Event" WHERE family_id='icloud-family' AND title=?1`)
    .bind("Grandma's birthday")
    .first<{ id: string }>();
  await db.prepare(`DELETE FROM "Event" WHERE id=?1`).bind(bday!.id).run();
  server.requests = [];
  const pushed = await syncD1CalendarConnection(actor, id, { ...deps, now: new Date("2026-10-28T12:03:00Z") });
  check(
    pushed?.status === "ok" && pushed.pushed.updated === 1 && pushed.pushed.deleted === 1,
    `local edit and delete pushed: ${JSON.stringify(pushed)}`,
  );
  check(server.get("swim.ics")?.ics.includes("SUMMARY:Swimming (moved)"), "edit reached iCloud");
  check(
    server.requests.some((r) => r.method === "PUT" && r.headers["if-match"]),
    "update used If-Match",
  );
  check(!server.get("bday.ics"), "delete reached iCloud");
  check(
    !server.objects.has(`${FAKE_CALENDAR_PATH}missing.ics`),
    "no stray objects",
  );

  // Password revoked at appleid.apple.com -> 401 -> reconnect, stored password cleared.
  server.password = fakeAppPassword(122);
  server.put("new.ics", SINGLE_ICS.replace("swim-1", "swim-2"));
  const revoked = await syncD1CalendarConnection(actor, id, { ...deps, now: new Date("2026-10-28T12:10:00Z") });
  check(revoked?.status === "reauth_required", "401 marks the connection for reconnect");
  const cleared = await readD1CalendarConnectionSecret(actor, id, db);
  check(cleared?.status === "reauth_required" && cleared.access_token_enc === null, "rejected password removed");

  const removed = await clearD1CalendarConnection(actor, id, db);
  check(removed === 5, `disconnect removes imported events: ${removed}`);
  check((await readD1CalendarConnections(actor, db))?.length === 0, "disconnect deletes the credentials row");
  return {
    sealedAtRest: true,
    discovery: true,
    pull: true,
    ctagNoop: true,
    pushIfMatch: true,
    pushDelete: true,
    reauthClearsPassword: true,
    disconnect: true,
  };
}
