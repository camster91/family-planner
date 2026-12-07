// iCloud CalDAV adapter, XML reader and credential sealing. Recorded-shape
// iCloud XML from fake-caldav.ts; nothing reaches the network.

import { CalDavXmlError, parseMultistatus, parseXml } from "../caldav-xml";
import { ProviderHttpError, assertProviderUrl } from "../http";
import { buildICalendar, calendarUrl, createICloudAdapter } from "../icloud";
import {
  basicAuthorization,
  normaliseAppPassword,
  normaliseAppleId,
  openICloudCredentials,
  sealICloudCredentials,
} from "../icloud-credentials";
import {
  ALLDAY_ICS,
  FAKE_CALENDAR_ID,
  FAKE_CALENDAR_PATH,
  FakeCalDav,
  HOME_LISTING_XML,
  SERIES_ICS,
  SINGLE_ICS,
  fakeAppPassword,
  fakeAuthorization,
  FAKE_APP_PASSWORD,
} from "./fake-caldav";
import type { EventInput } from "../types";

const TZ = "America/Toronto";
const WINDOW = {
  start: new Date("2026-10-01T00:00:00Z"),
  end: new Date("2027-04-01T00:00:00Z"),
};
const noSleep = { sleep: async () => undefined };

function adapterWith(server: FakeCalDav) {
  return createICloudAdapter({ fetchImpl: server.fetch, ...noSleep });
}

function input(over: Partial<EventInput> = {}): EventInput {
  return {
    title: "Family dinner",
    description: null,
    location: null,
    start: new Date("2026-10-29T22:00:00Z"),
    end: new Date("2026-10-29T23:00:00Z"),
    allDay: false,
    timeZone: TZ,
    marker: { connectionId: "conn-1", eventId: "event-1" },
    ...over,
  };
}

const ORIGINAL_SECRET = process.env.JWT_SECRET;
beforeAll(() => {
  process.env.JWT_SECRET = "test-only-jwt-secret-for-icloud";
});
afterAll(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = ORIGINAL_SECRET;
});

describe("caldav-xml", () => {
  it("reads iCloud multistatus with default and prefixed namespaces", () => {
    const rows = parseMultistatus(HOME_LISTING_XML);
    expect(rows.map((r) => r.href)).toContain("/123456789/calendars/home-calendar/");
    const home = rows.find((r) => r.href.endsWith("home-calendar/"))!;
    expect(home.props.get("displayname")?.text).toBe("Home & Family");
    expect(home.props.get("supported-calendar-component-set")?.children[0].attrs.name).toBe("VEVENT");
  });

  it("ignores non-2xx propstat blocks and keeps CDATA verbatim", () => {
    const rows = parseMultistatus(
      `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/a</d:href>` +
        `<d:propstat><d:prop><d:getetag>"1"</d:getetag><x:data xmlns:x="y"><![CDATA[a<b&c]]></x:data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>` +
        `<d:propstat><d:prop><d:displayname/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response></d:multistatus>`,
    );
    expect(rows[0].props.get("data")?.text).toBe("a<b&c");
    expect(rows[0].props.has("displayname")).toBe(false);
  });

  it.each([
    ["doctype", `<!DOCTYPE x [<!ENTITY a "b">]><multistatus/>`],
    ["mismatched tags", `<a><b></a></b>`],
    ["unclosed", `<a><b>`],
    ["two roots", `<a/><b/>`],
    ["bad char ref", `<a>&#x110000;</a>`],
  ])("refuses %s", (_label, xml) => {
    expect(() => parseXml(xml)).toThrow(CalDavXmlError);
  });
});

describe("credentials", () => {
  it("accepts only app-specific passwords and email Apple IDs", () => {
    expect(normaliseAppPassword(FAKE_APP_PASSWORD.toUpperCase().replace(/-/g, " "))).toBe(FAKE_APP_PASSWORD);
    expect(normaliseAppPassword("short")).toBeNull();
    expect(normaliseAppPassword(`${FAKE_APP_PASSWORD.slice(0, -1)}1`)).toBeNull();
    expect(normaliseAppleId("  Parent@Example.TEST ")).toBe("parent@example.test");
    expect(normaliseAppleId("not-an-email")).toBeNull();
  });

  it("seals with secret-box, bound to household and member", () => {
    const sealed = sealICloudCredentials({ appleId: "a@b.test", password: FAKE_APP_PASSWORD }, "fam-a", "user-a");
    expect(sealed).not.toContain("abcd");
    expect(sealed).not.toContain("a@b.test");
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(openICloudCredentials(sealed, "fam-a", "user-a")).toEqual({
      appleId: "a@b.test",
      password: FAKE_APP_PASSWORD,
    });
    expect(openICloudCredentials(sealed, "fam-b", "user-a")).toBeNull();
    expect(openICloudCredentials(sealed, "fam-a", "user-b")).toBeNull();
    expect(openICloudCredentials("v1:x:y:z", "fam-a", "user-a")).toBeNull();
    expect(basicAuthorization({ appleId: "a@b.test", password: "p" })).toBe(
      `Basic ${Buffer.from("a@b.test:p").toString("base64")}`,
    );
  });
});

describe("host allowlist", () => {
  it("allows only iCloud CalDAV hosts", () => {
    expect(() => assertProviderUrl("https://caldav.icloud.com/")).not.toThrow();
    expect(() => assertProviderUrl("https://p42-caldav.icloud.com/1/calendars/")).not.toThrow();
    expect(() => assertProviderUrl("https://p42-caldav.icloud.com.evil.test/")).toThrow(ProviderHttpError);
    expect(() => assertProviderUrl("https://evil.icloud.com/")).toThrow(ProviderHttpError);
    expect(() => calendarUrl("https://p42-caldav.icloud.com/1/calendars/x")).toThrow(ProviderHttpError);
  });
});

describe("iCloud adapter", () => {
  it("discovers writable event calendars from the principal", async () => {
    const server = new FakeCalDav();
    const cals = await adapterWith(server).listCalendars(fakeAuthorization());
    expect(cals).toEqual([
      { id: FAKE_CALENDAR_ID, name: "Home & Family", primary: true, canWrite: true },
      {
        id: "https://p42-caldav.icloud.com/123456789/calendars/shared-school/",
        name: "School (shared)",
        primary: false,
        canWrite: false,
      },
    ]);
    // Discovery goes root -> principal -> home on the partition host.
    expect(server.requests.map((r) => `${r.method} ${r.url} ${r.headers.depth}`)).toEqual([
      "PROPFIND https://caldav.icloud.com/ 0",
      "PROPFIND https://caldav.icloud.com/123456789/principal/ 0",
      "PROPFIND https://p42-caldav.icloud.com/123456789/calendars/ 1",
    ]);
  });

  it("maps 401 to unauthorized and 5xx to a back-off error", async () => {
    const server = new FakeCalDav();
    server.password = fakeAppPassword(122);
    await expect(adapterWith(server).listCalendars(fakeAuthorization())).rejects.toMatchObject({
      code: "unauthorized",
    });
    const busy = new FakeCalDav();
    busy.failNext = [500];
    await expect(adapterWith(busy).listCalendars(fakeAuthorization())).rejects.toMatchObject({
      code: "rate_limited",
    });
    const limited = new FakeCalDav();
    limited.failNext = [429, 429, 429, 429];
    await expect(adapterWith(limited).listCalendars(fakeAuthorization())).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it("pulls single, all-day and recurring events as a full listing", async () => {
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS, "bday.ics": ALLDAY_ICS, "piano.ics": SERIES_ICS });
    const result = await adapterWith(server).pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    expect(result.full).toBe(true);
    expect(result.nextCursor).toBe(`20270401~"ctag-4"`);
    const swim = result.events.find((e) => e.id === `${FAKE_CALENDAR_PATH}swim.ics`)!;
    expect(swim).toMatchObject({
      title: "Swimming & lunch",
      location: "Pool",
      allDay: false,
      start: new Date("2026-10-29T16:00:00Z"),
      end: new Date("2026-10-29T17:00:00Z"),
      etag: '"e1"',
      updated: new Date("2026-10-01T12:00:00Z"),
    });
    const bday = result.events.find((e) => e.id === `${FAKE_CALENDAR_PATH}bday.ics`)!;
    expect(bday).toMatchObject({
      allDay: true,
      start: new Date("2026-10-30T04:00:00Z"),
      end: new Date("2026-10-31T04:00:00Z"),
    });
    const piano = result.events.filter((e) => e.id.startsWith(`${FAKE_CALENDAR_PATH}piano.ics#`));
    expect(piano).toHaveLength(4);
    const moved = piano.find((e) => e.title === "Piano (moved)")!;
    expect(moved.id).toBe(`${FAKE_CALENDAR_PATH}piano.ics#${Date.parse("2026-11-05T21:00:00Z")}`);
    expect(moved.start).toEqual(new Date("2026-11-05T22:00:00Z"));
  });

  it("skips the listing when the collection tag is unchanged", async () => {
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS });
    const adapter = adapterWith(server);
    const first = await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    server.requests = [];
    const again = await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, first.nextCursor, WINDOW, TZ);
    expect(again).toEqual({ events: [], nextCursor: first.nextCursor, full: false });
    expect(server.requests.map((r) => r.method)).toEqual(["PROPFIND"]);
    server.put("bday.ics", ALLDAY_ICS);
    const changed = await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, first.nextCursor, WINDOW, TZ);
    expect(changed.full).toBe(true);
    expect(changed.events).toHaveLength(2);
  });

  it("lists again when the window moves even if the tag is unchanged", async () => {
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS });
    const adapter = adapterWith(server);
    const first = await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    const nextDay = {
      start: new Date("2026-10-02T00:00:00Z"),
      end: new Date("2027-04-02T00:00:00Z"),
    };
    const moved = await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, first.nextCursor, nextDay, TZ);
    expect(moved.full).toBe(true);
    expect(moved.events).toHaveLength(1);
    expect(moved.nextCursor).toBe(`20270402~"ctag-2"`);
  });

  it("stops (never sweeps) when a series expansion is cut short", async () => {
    const endless = SERIES_ICS.replace("RRULE:FREQ=WEEKLY;COUNT=4", "RRULE:FREQ=MINUTELY");
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS, "endless.ics": endless });
    await expect(
      adapterWith(server).pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ),
    ).rejects.toMatchObject({ code: "bad_response" });
  });

  it("gives an edited instance its own LAST-MODIFIED", async () => {
    const stamped = SERIES_ICS.replace(
      "RRULE:FREQ=WEEKLY;COUNT=4",
      "RRULE:FREQ=WEEKLY;COUNT=4\r\nLAST-MODIFIED:20261001T120000Z",
    ).replace("SUMMARY:Piano (moved)", "SUMMARY:Piano (moved)\r\nLAST-MODIFIED:20261020T090000Z");
    const server = new FakeCalDav({ "piano.ics": stamped });
    const result = await adapterWith(server).pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    const moved = result.events.find((e) => e.title === "Piano (moved)")!;
    const plain = result.events.find((e) => e.title === "Piano")!;
    expect(moved.updated).toEqual(new Date("2026-10-20T09:00:00Z"));
    expect(plain.updated).toEqual(new Date("2026-10-01T12:00:00Z"));
  });

  it("stops (never sweeps) when one object cannot be read", async () => {
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS, "bad.ics": "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR" });
    await expect(
      adapterWith(server).pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ),
    ).rejects.toMatchObject({ code: "bad_response" });
  });

  it("refuses a tampered calendar id or object path", async () => {
    const adapter = adapterWith(new FakeCalDav());
    await expect(
      adapter.pull(fakeAuthorization(), "https://evil.test/cal/", null, WINDOW, TZ),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      adapter.remove(fakeAuthorization(), FAKE_CALENDAR_ID, "/999/calendars/other/x.ics"),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      adapter.remove(fakeAuthorization(), FAKE_CALENDAR_ID, "https://evil.test/x.ics"),
    ).rejects.toMatchObject({ code: "blocked_host" });
  });

  it("creates with If-None-Match and resolves a retried create", async () => {
    const server = new FakeCalDav();
    const adapter = adapterWith(server);
    const created = await adapter.create(fakeAuthorization(), FAKE_CALENDAR_ID, input());
    expect(created.id).toMatch(new RegExp(`^${FAKE_CALENDAR_PATH}hw-[0-9a-f]{40}\\.ics$`));
    const put = server.requests.find((r) => r.method === "PUT")!;
    expect(put.headers["if-none-match"]).toBe("*");
    expect(put.headers["content-type"]).toContain("text/calendar");
    const stored = server.objects.get(created.id)!;
    expect(stored.ics).toContain("SUMMARY:Family dinner");
    expect(stored.ics).toContain("X-HEREWOVEN-MARKER:conn-1/event-1");
    expect(stored.ics).toContain("DTSTART:20261029T220000Z");
    const again = await adapter.create(fakeAuthorization(), FAKE_CALENDAR_ID, input());
    expect(again).toMatchObject({ id: created.id, etag: stored.etag });
    expect(server.objects.size).toBe(1);
    // The marker comes back on pull, so a lost link write re-links.
    const pulled = await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    expect(pulled.events[0].marker).toEqual({ connectionId: "conn-1", eventId: "event-1" });
  });

  it("writes all-day events as dates with an exclusive end", () => {
    const ics = buildICalendar(
      input({ allDay: true, start: new Date("2026-10-30T04:00:00Z"), end: new Date("2026-10-31T04:00:00Z") }),
      "uid@herewoven",
      new Date("2026-10-28T12:00:00Z"),
    );
    expect(ics).toContain("DTSTART;VALUE=DATE:20261030");
    expect(ics).toContain("DTEND;VALUE=DATE:20261031");
  });

  it("updates with If-Match and keeps alarms", async () => {
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS });
    const result = await adapterWith(server).update(
      fakeAuthorization(),
      FAKE_CALENDAR_ID,
      `${FAKE_CALENDAR_PATH}swim.ics`,
      input({ title: "Swimming (late)", location: "Pool" }),
    );
    expect(result?.etag).toBe('"e2"');
    const put = server.requests.find((r) => r.method === "PUT")!;
    expect(put.headers["if-match"]).toBe('"e1"');
    const ics = server.get("swim.ics")!.ics;
    expect(ics).toContain("SUMMARY:Swimming (late)");
    expect(ics).toContain("BEGIN:VALARM");
    expect(ics).not.toContain("TZID=America/Toronto:20261029T120000");
  });

  it("retries the read-modify-write once on 412 and returns null when gone", async () => {
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS });
    const realFetch = server.fetch;
    let raced = false;
    server.fetch = async (url, init) => {
      if (!raced && (init?.method ?? "GET") === "PUT") {
        raced = true;
        server.put("swim.ics", SINGLE_ICS.replace("Pool", "Lake")); // someone edits on the phone
      }
      return realFetch(url, init);
    };
    const adapter = createICloudAdapter({ fetchImpl: server.fetch, ...noSleep });
    const result = await adapter.update(fakeAuthorization(), FAKE_CALENDAR_ID, `${FAKE_CALENDAR_PATH}swim.ics`, input());
    expect(result).not.toBeNull();
    expect(server.requests.filter((r) => r.method === "GET")).toHaveLength(2);
    expect(
      await adapter.update(fakeAuthorization(), FAKE_CALENDAR_ID, `${FAKE_CALENDAR_PATH}gone.ics`, input()),
    ).toBeNull();
  });

  it("edits one occurrence of a series as an override", async () => {
    const server = new FakeCalDav({ "piano.ics": SERIES_ICS });
    const occurrence = Date.parse("2026-11-12T21:00:00Z");
    await adapterWith(server).update(
      fakeAuthorization(),
      FAKE_CALENDAR_ID,
      `${FAKE_CALENDAR_PATH}piano.ics#${occurrence}`,
      input({ title: "Piano recital", start: new Date("2026-11-12T23:00:00Z"), end: new Date("2026-11-13T00:00:00Z") }),
    );
    const ics = server.get("piano.ics")!.ics;
    expect(ics).toContain("RECURRENCE-ID;TZID=America/Toronto:20261112T160000");
    expect(ics).toContain("SUMMARY:Piano recital");
    expect(ics.match(/RRULE/g)).toHaveLength(1);
    const pulled = await adapterWith(server).pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    const edited = pulled.events.find((e) => e.id.endsWith(`#${occurrence}`))!;
    expect(edited).toMatchObject({ title: "Piano recital", start: new Date("2026-11-12T23:00:00Z") });
    expect(pulled.events.filter((e) => e.id.includes("piano.ics#"))).toHaveLength(4);
  });

  it("deletes one occurrence with EXDATE and a whole event with DELETE", async () => {
    const server = new FakeCalDav({ "piano.ics": SERIES_ICS, "swim.ics": SINGLE_ICS });
    const adapter = adapterWith(server);
    const moved = Date.parse("2026-11-05T21:00:00Z");
    await adapter.remove(fakeAuthorization(), FAKE_CALENDAR_ID, `${FAKE_CALENDAR_PATH}piano.ics#${moved}`);
    const ics = server.get("piano.ics")!.ics;
    expect(ics).toContain("EXDATE;TZID=America/Toronto:20261105T160000");
    expect(ics).not.toContain("Piano (moved)");
    const pulled = await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    expect(pulled.events.filter((e) => e.id.includes("piano.ics#"))).toHaveLength(3);
    await adapter.remove(fakeAuthorization(), FAKE_CALENDAR_ID, `${FAKE_CALENDAR_PATH}swim.ics`);
    expect(server.get("swim.ics")).toBeUndefined();
    // Already gone is fine.
    await expect(
      adapter.remove(fakeAuthorization(), FAKE_CALENDAR_ID, `${FAKE_CALENDAR_PATH}swim.ics`),
    ).resolves.toBeUndefined();
  });

  it("never puts credentials anywhere but the Authorization header", async () => {
    const server = new FakeCalDav({ "swim.ics": SINGLE_ICS });
    const adapter = adapterWith(server);
    await adapter.pull(fakeAuthorization(), FAKE_CALENDAR_ID, null, WINDOW, TZ);
    await adapter.create(fakeAuthorization(), FAKE_CALENDAR_ID, input());
    for (const r of server.requests) {
      expect(r.url).not.toContain("abcd");
      expect(r.body ?? "").not.toContain(FAKE_APP_PASSWORD.slice(0, 9));
      expect(r.body ?? "").not.toContain("parent@example.test");
    }
  });
});
