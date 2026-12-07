// Test-only in-memory iCloud CalDAV server (not a test file). Answers the
// requests the iCloud adapter makes with XML shaped like iCloud's own
// responses (default DAV: namespace, CalDAV / calendarserver prefixes,
// absolute partition-host home URL with an explicit :443, CDATA and
// entity-escaped calendar-data). No network: pass `fetchImpl` to the adapter.
// Shared by the jest tests and the workerd/D1 fixture.

export const FAKE_APPLE_ID = "parent@example.test";
/**
 * A fabricated app-specific password (four lowercase letter groups), built at
 * runtime so no credential-shaped literal sits in the repository.
 */
export function fakeAppPassword(firstCharCode = 97): string {
  return [0, 1, 2, 3]
    .map((g) =>
      String.fromCharCode(...[0, 1, 2, 3].map((i) => 97 + ((firstCharCode - 97 + g * 4 + i) % 26))),
    )
    .join("-");
}
export const FAKE_APP_PASSWORD = fakeAppPassword();
export const FAKE_HOST = "https://p42-caldav.icloud.com";
export const FAKE_HOME = "/123456789/calendars/";
export const FAKE_CALENDAR_PATH = `${FAKE_HOME}home-calendar/`;
export const FAKE_CALENDAR_ID = `${FAKE_HOST}${FAKE_CALENDAR_PATH}`;

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
}

export const ROOT_PRINCIPAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:"><response xmlns="DAV:"><href>/</href><propstat><prop><current-user-principal xmlns="DAV:"><href xmlns="DAV:">/123456789/principal/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;

export const PRINCIPAL_HOME_XML = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:"><response xmlns="DAV:"><href>/123456789/principal/</href><propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">https://p42-caldav.icloud.com:443/123456789/calendars/</href></calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;

export const HOME_LISTING_XML = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">
<response><href>/123456789/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456789/calendars/home-calendar/</href><propstat><prop><displayname>Home &amp; Family</displayname><resourcetype><collection/><C:calendar/></resourcetype><current-user-privilege-set><privilege><read/></privilege><privilege><write/></privilege></current-user-privilege-set><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456789/calendars/reminders/</href><propstat><prop><displayname>Reminders</displayname><resourcetype><collection/><C:calendar/></resourcetype><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456789/calendars/shared-school/</href><propstat><prop><displayname>School (shared)</displayname><resourcetype><collection/><C:calendar/></resourcetype><current-user-privilege-set><privilege><read/></privilege></current-user-privilege-set><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>
<response><href>/123456789/calendars/inbox/</href><propstat><prop><resourcetype><collection/><C:schedule-inbox/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
</multistatus>`;

export const SINGLE_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Apple Inc.//iPhone OS 18.0//EN",
  "BEGIN:VEVENT",
  "UID:swim-1@example.test",
  "DTSTAMP:20261001T120000Z",
  "LAST-MODIFIED:20261001T120000Z",
  "DTSTART;TZID=America/Toronto:20261029T120000",
  "DTEND;TZID=America/Toronto:20261029T130000",
  "SUMMARY:Swimming & lunch",
  "LOCATION:Pool",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "TRIGGER:-PT15M",
  "DESCRIPTION:Reminder",
  "END:VALARM",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

export const ALLDAY_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Apple Inc.//macOS 15.0//EN",
  "BEGIN:VEVENT",
  "UID:bday-1@example.test",
  "DTSTAMP:20261001T120000Z",
  "DTSTART;VALUE=DATE:20261030",
  "DTEND;VALUE=DATE:20261031",
  "SUMMARY:Grandma's birthday",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

// Weekly piano, Thursdays 16:00 Toronto, with one moved instance.
export const SERIES_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Apple Inc.//iPhone OS 18.0//EN",
  "BEGIN:VEVENT",
  "UID:piano@example.test",
  "DTSTAMP:20261001T120000Z",
  "DTSTART;TZID=America/Toronto:20261029T160000",
  "DTEND;TZID=America/Toronto:20261029T170000",
  "RRULE:FREQ=WEEKLY;COUNT=4",
  "SUMMARY:Piano",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:piano@example.test",
  "DTSTAMP:20261001T120000Z",
  "RECURRENCE-ID;TZID=America/Toronto:20261105T160000",
  "DTSTART;TZID=America/Toronto:20261105T170000",
  "DTEND;TZID=America/Toronto:20261105T180000",
  "SUMMARY:Piano (moved)",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

export interface FakeObject {
  etag: string;
  ics: string;
}

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

const escapeXml = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Stateful fake iCloud. `fetch` matches the adapter's FetchLike. */
export class FakeCalDav {
  objects = new Map<string, FakeObject>();
  ctag = 1;
  seq = 1;
  requests: Recorded[] = [];
  /** Statuses to answer the next requests with, before normal handling. */
  failNext: number[] = [];
  /** When set, only this password is accepted. */
  password = FAKE_APP_PASSWORD;

  constructor(seed: Record<string, string> = {}) {
    for (const [name, ics] of Object.entries(seed)) this.put(name, ics);
  }

  put(name: string, ics: string) {
    this.objects.set(`${FAKE_CALENDAR_PATH}${name}`, { etag: `"e${this.seq++}"`, ics });
    this.ctag++;
  }

  remove(name: string) {
    this.objects.delete(`${FAKE_CALENDAR_PATH}${name}`);
    this.ctag++;
  }

  get(name: string): FakeObject | undefined {
    return this.objects.get(`${FAKE_CALENDAR_PATH}${name}`);
  }

  fetch = async (rawUrl: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(rawUrl);
    const method = (init.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>))
      headers[k.toLowerCase()] = v;
    const body = typeof init.body === "string" ? init.body : null;
    this.requests.push({ method, url: rawUrl, headers, body });
    const forced = this.failNext.shift();
    if (forced) return new Response("<error/>", { status: forced });
    if (headers.authorization !== basic(FAKE_APPLE_ID, this.password))
      return new Response("Unauthorized", { status: 401 });
    const ms = (xml: string) =>
      new Response(xml, { status: 207, headers: { "content-type": "text/xml; charset=utf-8" } });

    if (method === "PROPFIND") {
      if (url.host === "caldav.icloud.com" && url.pathname === "/") return ms(ROOT_PRINCIPAL_XML);
      if (url.pathname === "/123456789/principal/") return ms(PRINCIPAL_HOME_XML);
      if (url.pathname === FAKE_HOME) return ms(HOME_LISTING_XML);
      if (url.pathname === FAKE_CALENDAR_PATH)
        return ms(`<?xml version="1.0" encoding="UTF-8"?><multistatus xmlns="DAV:" xmlns:CS="http://calendarserver.org/ns/"><response><href>${FAKE_CALENDAR_PATH}</href><propstat><prop><CS:getctag>"ctag-${this.ctag}"</CS:getctag></prop><status>HTTP/1.1 200 OK</status></propstat><propstat><prop><sync-token/></prop><status>HTTP/1.1 404 Not Found</status></propstat></response></multistatus>`);
      return new Response(null, { status: 404 });
    }
    if (method === "REPORT" && url.pathname === FAKE_CALENDAR_PATH) {
      let i = 0;
      const responses = [...this.objects].map(([path, obj]) => {
        // Alternate CDATA and entity-escaped calendar-data, as servers do.
        const data = i++ % 2 === 0 ? `<![CDATA[${obj.ics}]]>` : escapeXml(obj.ics);
        return `<response><href>${path}</href><propstat><prop><getetag>${escapeXml(obj.etag)}</getetag><C:calendar-data>${data}</C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
      });
      return ms(`<?xml version="1.0" encoding="UTF-8"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${responses.join("")}</multistatus>`);
    }
    const current = this.objects.get(url.pathname);
    if (method === "GET") {
      if (!current) return new Response(null, { status: 404 });
      return new Response(current.ics, { status: 200, headers: { etag: current.etag } });
    }
    if (method === "PUT") {
      if (headers["if-none-match"] === "*" && current) return new Response(null, { status: 412 });
      if (headers["if-match"] && (!current || headers["if-match"] !== current.etag))
        return new Response(null, { status: 412 });
      const etag = `"e${this.seq++}"`;
      this.objects.set(url.pathname, { etag, ics: body ?? "" });
      this.ctag++;
      return new Response(null, { status: current ? 204 : 201, headers: { etag } });
    }
    if (method === "DELETE") {
      if (!current) return new Response(null, { status: 404 });
      this.objects.delete(url.pathname);
      this.ctag++;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  };
}

export const fakeAuthorization = () => basic(FAKE_APPLE_ID, FAKE_APP_PASSWORD);
