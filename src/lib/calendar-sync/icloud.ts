// iCloud Calendar adapter over CalDAV (two-way iCloud sync).
//
// Runs on Workers: fetch + the dependency-free XML reader in caldav-xml.ts +
// ical.js (pure JS, already used for ICS subscriptions). The "token" every
// method receives is the HTTP Basic Authorization value built from the
// member's Apple ID and app-specific password (icloud-credentials.ts); it is
// never logged.
//
// Discovery: PROPFIND https://caldav.icloud.com/ current-user-principal ->
// PROPFIND principal calendar-home-set (a pNN-caldav.icloud.com URL) ->
// PROPFIND home Depth 1 -> calendar collections that hold VEVENTs. A
// calendar's id is its absolute collection URL; every URL is re-checked
// against the provider host allowlist (http.ts) before it is fetched.
//
// Pull: a Depth 0 PROPFIND reads the collection's sync-token (or getctag).
// Unchanged since the stored cursor -> nothing to do. Changed (or no cursor)
// -> one calendar-query REPORT for the sync window returning every object's
// etag and iCalendar data, expanded locally (parse.ts, RRULE/EXDATE/overrides)
// into one RemoteEvent per occurrence. The result is a full listing, so the
// engine's mark-and-sweep sees remote deletes, including a single instance
// removed from a series. External ids: the object path for a single event,
// "<path>#<occurrence start ms>" for an occurrence of a recurring series.
//
// Push: create = PUT of a new object at a deterministic name with
// If-None-Match: * (a retried create answers 412 and is resolved to the
// existing object, never a duplicate). Update = GET, edit the VEVENT (or add
// or replace the RECURRENCE-ID override for one occurrence) keeping alarms
// and anything else on it, PUT with If-Match: <etag from the GET>; a 412
// means it changed in between and the read-modify-write is retried once.
// Delete = DELETE of the object (the engine's rule is "local delete wins"),
// or for one occurrence an EXDATE on the series written with If-Match.
//
// Errors: 401 -> "unauthorized" (the engine marks the connection
// reauth_required and clears the stored password); 429/503 are retried with
// Retry-After by providerFetch; other 5xx -> "rate_limited" so the run ends
// with "busy, try later" and the next run (5 minutes on) tries again.

import ICAL from "ical.js";
import { normalizeTzid, parseIcsFeed } from "@/lib/calendar-import/parse";
import {
  // remove() has no time zone parameter in the adapter interface; all-day
  // occurrence ids are household-local midnights in the product's household
  // zone, the same default the engine passes everywhere else.
  DEFAULT_FAMILY_TIMEZONE as DEFAULT_TZ_FOR_DATES,
  timeZoneOffsetMs,
  zonedWallTimeToUtc,
} from "@/lib/calendar-import/timezone";
import {
  assertProviderUrl,
  MAX_RESPONSE_BYTES,
  ProviderHttpError,
  providerFetch,
  type HttpDeps,
} from "./http";
import {
  child,
  childrenNamed,
  parseMultistatus,
  textOf,
  type DavResponse,
} from "./caldav-xml";
import { createKey, instantToLocalDate, MAX_DESCRIPTION, MAX_LOCATION } from "./mapping";
import type {
  CalendarProviderAdapter,
  EventInput,
  LocalMarker,
  PullResult,
  PullWindow,
  PushResult,
  RemoteCalendar,
  RemoteEvent,
} from "./types";

type IcalComponent = InstanceType<typeof ICAL.Component>;
type IcalProperty = InstanceType<typeof ICAL.Property>;

export const ICLOUD_ROOT = "https://caldav.icloud.com/";
const MARKER_PROP = "x-herewoven-marker";
const PRODID = "-//Herewoven//Family calendar//EN";
const NS = `xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/"`;
const XML_HEAD = `<?xml version="1.0" encoding="utf-8"?>`;

export interface ICloudAdapter extends CalendarProviderAdapter {
  /** Discovery only: resolves with the calendars, or throws ("unauthorized" for a bad password). */
  verify(authorization: string): Promise<RemoteCalendar[]>;
}

async function readText(res: Response): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_RESPONSE_BYTES) throw new ProviderHttpError("too_large");
  const text = await res.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new ProviderHttpError("too_large");
  return text;
}

async function discard(res: Response) {
  try {
    await res.body?.cancel();
  } catch {
    // ignore
  }
}

/** Fixed-vocabulary errors for a non-2xx CalDAV answer. Bodies are dropped. */
async function failFor(res: Response): Promise<never> {
  await discard(res);
  if (res.status === 401) throw new ProviderHttpError("unauthorized", 401);
  if (res.status >= 500) throw new ProviderHttpError("rate_limited", res.status);
  throw new ProviderHttpError("http", res.status);
}

function quoteEtag(etag: string): string {
  return etag.startsWith('"') || etag.startsWith("W/") ? etag : `"${etag}"`;
}

function cleanEtag(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return v ? v : null;
}

/** The calendar collection URL, checked: allowlisted host, path ends in "/". */
export function calendarUrl(calendarId: string): URL {
  const url = assertProviderUrl(calendarId);
  if (!url.pathname.endsWith("/") || url.search || url.hash)
    throw new ProviderHttpError("blocked_host");
  return url;
}

/** Absolute object URL for a stored external id, only inside the calendar. */
function objectUrl(calendar: URL, path: string): URL {
  const url = assertProviderUrl(new URL(path, calendar).toString());
  if (
    url.origin !== calendar.origin ||
    !url.pathname.startsWith(calendar.pathname) ||
    url.pathname === calendar.pathname
  )
    throw new ProviderHttpError("blocked_host");
  return url;
}

function splitExternalId(externalId: string): { path: string; occurrence: number | null } {
  const hash = externalId.lastIndexOf("#");
  if (hash < 0) return { path: externalId, occurrence: null };
  const occurrence = Number(externalId.slice(hash + 1));
  if (!Number.isSafeInteger(occurrence)) throw new ProviderHttpError("bad_response");
  return { path: externalId.slice(0, hash), occurrence };
}

function utcStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

const unfold = (text: string) => text.replace(/\r?\n[ \t]/g, "");

function markerOf(text: string): LocalMarker | null {
  const m = /^X-HEREWOVEN-MARKER(?:;[^:\r\n]*)?:([^\r\n]+)$/im.exec(unfold(text));
  if (!m) return null;
  const [connectionId, eventId] = m[1].trim().split("/");
  return connectionId && eventId ? { connectionId, eventId } : null;
}

function lastModifiedOf(text: string): Date | null {
  const m = /^LAST-MODIFIED(?:;[^:\r\n]*)?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/im.exec(unfold(text));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function isRecurringObject(text: string): boolean {
  return /^(RRULE|RDATE|RECURRENCE-ID)[;:]/im.test(unfold(text));
}

/** The instant an ical.js DATE-TIME / DATE property value stands for. */
function instantOf(prop: IcalProperty, timeZone: string): number | null {
  const time = prop.getFirstValue() as InstanceType<typeof ICAL.Time> | null;
  if (!time || typeof time !== "object") return null;
  const wall = {
    year: time.year,
    month: time.month,
    day: time.day,
    hour: time.isDate ? 0 : time.hour,
    minute: time.isDate ? 0 : time.minute,
    second: time.isDate ? 0 : time.second,
  };
  if (time.isDate) return zonedWallTimeToUtc(wall, timeZone).getTime();
  const zone = time.zone as { tzid?: string } | undefined;
  if (zone?.tzid === "UTC")
    return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  const tzid = prop.getParameter("tzid");
  const iana = typeof tzid === "string" ? normalizeTzid(tzid) : null;
  return zonedWallTimeToUtc(wall, iana ?? timeZone).getTime();
}

function dateValue(day: string) {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  return ICAL.Time.fromData({ year, month, day: dayOfMonth, isDate: true });
}

function setTime(event: IcalComponent, name: "dtstart" | "dtend", value: InstanceType<typeof ICAL.Time>) {
  event.removeAllProperties(name);
  const prop = new ICAL.Property(name);
  prop.setValue(value);
  event.addProperty(prop);
}

/** Write the synced fields onto a VEVENT, keeping everything else on it. */
function applyInput(event: IcalComponent, input: EventInput, now: Date) {
  event.updatePropertyWithValue("summary", input.title);
  if (input.description) event.updatePropertyWithValue("description", input.description.slice(0, MAX_DESCRIPTION));
  else event.removeAllProperties("description");
  if (input.location) event.updatePropertyWithValue("location", input.location.slice(0, MAX_LOCATION));
  else event.removeAllProperties("location");
  event.removeAllProperties("duration");
  if (input.allDay) {
    setTime(event, "dtstart", dateValue(instantToLocalDate(input.start, input.timeZone)));
    setTime(event, "dtend", dateValue(instantToLocalDate(input.end, input.timeZone)));
  } else {
    setTime(event, "dtstart", ICAL.Time.fromJSDate(input.start, true));
    setTime(event, "dtend", ICAL.Time.fromJSDate(input.end, true));
  }
  event.updatePropertyWithValue("dtstamp", ICAL.Time.fromJSDate(now, true));
  event.updatePropertyWithValue("last-modified", ICAL.Time.fromJSDate(now, true));
  const sequence = Number(event.getFirstPropertyValue("sequence") ?? 0);
  event.updatePropertyWithValue("sequence", Number.isFinite(sequence) ? sequence + 1 : 1);
}

/**
 * A RECURRENCE-ID / EXDATE property for one occurrence, written in the same
 * form as the series' DTSTART (date, UTC, or wall time with the same TZID),
 * so every client (and our own expansion) matches it to the right instance.
 */
function occurrenceProperty(
  name: "recurrence-id" | "exdate",
  master: IcalComponent,
  occurrence: number,
  timeZone: string,
): IcalProperty {
  const prop = new ICAL.Property(name);
  const dtstart = master.getFirstProperty("dtstart");
  const start = dtstart?.getFirstValue() as InstanceType<typeof ICAL.Time> | null;
  if (start?.isDate) {
    prop.setValue(dateValue(instantToLocalDate(new Date(occurrence), timeZone)));
    return prop;
  }
  const zone = start?.zone as { tzid?: string } | undefined;
  if (!start || zone?.tzid === "UTC") {
    prop.setValue(ICAL.Time.fromJSDate(new Date(occurrence), true));
    return prop;
  }
  const tzid = dtstart?.getParameter("tzid");
  const iana = typeof tzid === "string" ? normalizeTzid(tzid) : null;
  const wallZone = iana ?? timeZone;
  const local = new Date(occurrence + timeZoneOffsetMs(occurrence, wallZone));
  prop.setValue(
    ICAL.Time.fromData({
      year: local.getUTCFullYear(),
      month: local.getUTCMonth() + 1,
      day: local.getUTCDate(),
      hour: local.getUTCHours(),
      minute: local.getUTCMinutes(),
      second: local.getUTCSeconds(),
      isDate: false,
    }),
  );
  if (typeof tzid === "string") prop.setParameter("tzid", tzid);
  return prop;
}

function parseObject(text: string): IcalComponent {
  try {
    const root = new ICAL.Component(ICAL.parse(text));
    if (root.name !== "vcalendar") throw new Error("not a calendar");
    return root;
  } catch {
    throw new ProviderHttpError("bad_response");
  }
}

function masterOrNull(root: IcalComponent): IcalComponent | null {
  return root.getAllSubcomponents("vevent").find((e: IcalComponent) => !e.hasProperty("recurrence-id")) ?? null;
}

/** LAST-MODIFIED of one VEVENT, or null. */
function modifiedOf(event: IcalComponent | null | undefined): Date | null {
  const value = event?.getFirstPropertyValue("last-modified") as InstanceType<typeof ICAL.Time> | null | undefined;
  if (!value || typeof value !== "object" || typeof value.toJSDate !== "function") return null;
  const d = value.toJSDate();
  return Number.isNaN(d.getTime()) ? null : d;
}

function masterOf(root: IcalComponent): IcalComponent {
  const master = root
    .getAllSubcomponents("vevent")
    .find((e: IcalComponent) => !e.hasProperty("recurrence-id"));
  if (!master) throw new ProviderHttpError("bad_response");
  return master;
}

function overrideFor(root: IcalComponent, occurrence: number, timeZone: string): IcalComponent | undefined {
  return root.getAllSubcomponents("vevent").find((e: IcalComponent) => {
    const rid = e.getFirstProperty("recurrence-id");
    return rid ? instantOf(rid, timeZone) === occurrence : false;
  });
}

/** A new single-event iCalendar object for a family event. */
export function buildICalendar(input: EventInput, uid: string, now: Date): string {
  const root = new ICAL.Component(["vcalendar", [], []]);
  root.updatePropertyWithValue("version", "2.0");
  root.updatePropertyWithValue("prodid", PRODID);
  const event = new ICAL.Component("vevent");
  event.updatePropertyWithValue("uid", uid);
  event.updatePropertyWithValue(MARKER_PROP, `${input.marker.connectionId}/${input.marker.eventId}`);
  applyInput(event, input, now);
  event.updatePropertyWithValue("sequence", 0);
  root.addSubcomponent(event);
  return root.toString();
}

export function createICloudAdapter(deps: HttpDeps = {}): ICloudAdapter {
  const send = (
    url: string,
    method: string,
    authorization: string,
    init: { body?: string; depth?: "0" | "1"; contentType?: string; headers?: Record<string, string> } = {},
  ) =>
    providerFetch(
      url,
      {
        method,
        headers: {
          Authorization: authorization,
          ...(init.depth ? { Depth: init.depth } : {}),
          ...(init.body ? { "Content-Type": init.contentType ?? "application/xml; charset=utf-8" } : {}),
          ...(init.headers ?? {}),
        },
        ...(init.body ? { body: init.body } : {}),
      },
      deps,
    );

  const multistatus = async (
    url: string,
    method: "PROPFIND" | "REPORT",
    authorization: string,
    depth: "0" | "1",
    body: string,
  ): Promise<DavResponse[]> => {
    const res = await send(url, method, authorization, { body, depth });
    if (res.status !== 207) await failFor(res);
    try {
      return parseMultistatus(await readText(res));
    } catch (err) {
      if (err instanceof ProviderHttpError) throw err;
      throw new ProviderHttpError("bad_response", 207);
    }
  };

  const hrefProp = (responses: DavResponse[], prop: string, base: string): URL => {
    for (const r of responses) {
      const href = textOf(child(r.props.get(prop), "href"));
      if (href) return assertProviderUrl(new URL(href, base).toString());
    }
    throw new ProviderHttpError("bad_response");
  };

  async function listCalendars(authorization: string): Promise<RemoteCalendar[]> {
    const principal = hrefProp(
      await multistatus(
        ICLOUD_ROOT,
        "PROPFIND",
        authorization,
        "0",
        `${XML_HEAD}<d:propfind ${NS}><d:prop><d:current-user-principal/></d:prop></d:propfind>`,
      ),
      "current-user-principal",
      ICLOUD_ROOT,
    );
    const home = hrefProp(
      await multistatus(
        principal.toString(),
        "PROPFIND",
        authorization,
        "0",
        `${XML_HEAD}<d:propfind ${NS}><d:prop><c:calendar-home-set/></d:prop></d:propfind>`,
      ),
      "calendar-home-set",
      principal.toString(),
    );
    const listing = await multistatus(
      home.toString(),
      "PROPFIND",
      authorization,
      "1",
      `${XML_HEAD}<d:propfind ${NS}><d:prop><d:displayname/><d:resourcetype/><d:current-user-privilege-set/><c:supported-calendar-component-set/></d:prop></d:propfind>`,
    );
    const out: RemoteCalendar[] = [];
    for (const r of listing) {
      if (!child(r.props.get("resourcetype"), "calendar")) continue;
      const comps = r.props.get("supported-calendar-component-set");
      if (comps && !childrenNamed(comps, "comp").some((c) => (c.attrs.name ?? "").toUpperCase() === "VEVENT"))
        continue;
      let url: URL;
      try {
        url = calendarUrl(new URL(r.href, home).toString());
      } catch {
        continue;
      }
      const privileges = r.props.get("current-user-privilege-set");
      const canWrite =
        !privileges ||
        childrenNamed(privileges, "privilege").some((p) =>
          p.children.some((c) => c.name === "write" || c.name === "write-content" || c.name === "all"),
        );
      const segments = url.pathname.split("/").filter(Boolean);
      out.push({
        id: url.toString(),
        name: (textOf(r.props.get("displayname")) ?? segments[segments.length - 1] ?? "iCloud").slice(0, 120),
        primary: false,
        canWrite,
      });
    }
    // iCloud has no "primary" flag: offer the first writable calendar first.
    const first = out.find((c) => c.canWrite);
    if (first) first.primary = true;
    return out;
  }

  async function collectionTag(authorization: string, calendar: URL): Promise<string | null> {
    const responses = await multistatus(
      calendar.toString(),
      "PROPFIND",
      authorization,
      "0",
      `${XML_HEAD}<d:propfind ${NS}><d:prop><d:sync-token/><cs:getctag/></d:prop></d:propfind>`,
    );
    for (const r of responses) {
      const tag = textOf(r.props.get("sync-token")) ?? textOf(r.props.get("getctag"));
      if (tag) return tag.slice(0, 1000);
    }
    return null;
  }

  async function pull(
    authorization: string,
    calendarId: string,
    cursor: string | null,
    window: PullWindow,
    timeZone: string,
  ): Promise<PullResult> {
    const calendar = calendarUrl(calendarId);
    // Read the tag first: a change made while the listing runs is seen next time.
    const tag = await collectionTag(authorization, calendar);
    // The cursor names the window's last day too: an unchanged calendar still
    // needs a fresh listing once the window moves, or recurring occurrences and
    // future events entering it would wait for the engine's cursor expiry.
    const nextCursor = tag ? `${utcStamp(window.end).slice(0, 8)}~${tag}` : null;
    if (cursor && nextCursor && cursor === nextCursor) return { events: [], nextCursor: cursor, full: false };
    const responses = await multistatus(
      calendar.toString(),
      "REPORT",
      authorization,
      "1",
      `${XML_HEAD}<c:calendar-query ${NS}><d:prop><d:getetag/><c:calendar-data/></d:prop>` +
        `<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">` +
        `<c:time-range start="${utcStamp(window.start)}" end="${utcStamp(window.end)}"/>` +
        `</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`,
    );
    const events: RemoteEvent[] = [];
    for (const r of responses) {
      const text = textOf(r.props.get("calendar-data"));
      if (!text) continue;
      const path = objectUrl(calendar, r.href).pathname;
      const etag = cleanEtag(textOf(r.props.get("getetag")));
      let parsed;
      try {
        parsed = parseIcsFeed(text, {
          windowStart: window.start,
          windowEnd: window.end,
          defaultTimeZone: timeZone,
        });
      } catch {
        parsed = null;
      }
      // Never treat an unreadable or cut-short object as deleted: a full
      // listing that missed occurrences would remove their family events.
      // Stop the run instead.
      if (!parsed || parsed.truncated) throw new ProviderHttpError("bad_response");
      const recurring = isRecurringObject(text);
      const marker = markerOf(text);
      const root = recurring ? parseObject(text) : null;
      const master = root ? masterOrNull(root) : null;
      const objectUpdated = lastModifiedOf(text);
      for (const o of parsed.occurrences) {
        // An edited instance carries its own LAST-MODIFIED, often newer than
        // the master's: conflict resolution must see that one.
        const updated = root
          ? modifiedOf(overrideFor(root, o.occurrenceStart.getTime(), timeZone) ?? master) ?? objectUpdated
          : objectUpdated;
        events.push({
          id: recurring ? `${path}#${o.occurrenceStart.getTime()}` : path,
          deleted: false,
          title: o.title,
          description: o.description,
          location: o.location,
          start: o.start,
          end: o.end,
          allDay: o.allDay,
          etag,
          updated,
          marker: recurring ? null : marker,
        });
      }
    }
    return { events, nextCursor, full: true };
  }

  async function getObject(authorization: string, url: URL): Promise<{ etag: string | null; text: string } | null> {
    const res = await send(url.toString(), "GET", authorization);
    if (res.status === 404 || res.status === 410) {
      await discard(res);
      return null;
    }
    if (!res.ok) await failFor(res);
    return { etag: cleanEtag(res.headers.get("etag")), text: await readText(res) };
  }

  async function putObject(
    authorization: string,
    url: URL,
    body: string,
    condition: Record<string, string>,
  ): Promise<{ status: "ok"; etag: string | null } | { status: "precondition" | "gone" }> {
    const res = await send(url.toString(), "PUT", authorization, {
      body,
      contentType: "text/calendar; charset=utf-8",
      headers: condition,
    });
    if (res.status === 412) {
      await discard(res);
      return { status: "precondition" };
    }
    if (res.status === 404 || res.status === 410) {
      await discard(res);
      return { status: "gone" };
    }
    if (!res.ok) await failFor(res);
    await discard(res);
    return { status: "ok", etag: cleanEtag(res.headers.get("etag")) };
  }

  /** GET, edit, PUT If-Match; retried once when the object changed in between. */
  async function readModifyWrite(
    authorization: string,
    url: URL,
    edit: (root: IcalComponent) => void,
  ): Promise<{ etag: string | null } | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = await getObject(authorization, url);
      if (!current) return null;
      const root = parseObject(current.text);
      edit(root);
      const written = await putObject(
        authorization,
        url,
        root.toString(),
        current.etag ? { "If-Match": quoteEtag(current.etag) } : {},
      );
      if (written.status === "gone") return null;
      if (written.status === "ok") return { etag: written.etag };
    }
    throw new ProviderHttpError("http", 412);
  }

  return {
    provider: "icloud",
    verify: listCalendars,
    listCalendars,
    pull,

    async create(authorization, calendarId, input): Promise<PushResult> {
      const calendar = calendarUrl(calendarId);
      const key = createKey(input.marker.connectionId, input.marker.eventId).slice(0, 40);
      const url = objectUrl(calendar, `${calendar.pathname}hw-${key}.ics`);
      const now = new Date();
      const written = await putObject(authorization, url, buildICalendar(input, `hw-${key}@herewoven`, now), {
        "If-None-Match": "*",
      });
      if (written.status === "ok") return { id: url.pathname, etag: written.etag, updated: now };
      if (written.status === "gone") throw new ProviderHttpError("http", 404);
      // 412: a retried create already wrote it. Use the existing object.
      const existing = await getObject(authorization, url);
      if (!existing) throw new ProviderHttpError("http", 412);
      return { id: url.pathname, etag: existing.etag, updated: lastModifiedOf(existing.text) };
    },

    async update(authorization, calendarId, externalId, input): Promise<PushResult | null> {
      const calendar = calendarUrl(calendarId);
      const { path, occurrence } = splitExternalId(externalId);
      const url = objectUrl(calendar, path);
      const now = new Date();
      const result = await readModifyWrite(authorization, url, (root) => {
        if (occurrence === null) {
          applyInput(masterOf(root), input, now);
          return;
        }
        const master = masterOf(root);
        let override = overrideFor(root, occurrence, input.timeZone);
        if (!override) {
          override = new ICAL.Component(JSON.parse(JSON.stringify(master.toJSON())));
          for (const name of ["rrule", "rdate", "exdate", "recurrence-id"]) override.removeAllProperties(name);
          override.addProperty(occurrenceProperty("recurrence-id", master, occurrence, input.timeZone));
          root.addSubcomponent(override);
        }
        applyInput(override, input, now);
      });
      return result ? { id: externalId, etag: result.etag, updated: now } : null;
    },

    async remove(authorization, calendarId, externalId): Promise<void> {
      const calendar = calendarUrl(calendarId);
      const { path, occurrence } = splitExternalId(externalId);
      const url = objectUrl(calendar, path);
      if (occurrence === null) {
        const res = await send(url.toString(), "DELETE", authorization);
        if (res.ok || res.status === 404 || res.status === 410) {
          await discard(res);
          return;
        }
        await failFor(res);
      }
      await readModifyWrite(authorization, url, (root) => {
        const master = masterOf(root);
        const override = overrideFor(root, occurrence as number, DEFAULT_TZ_FOR_DATES);
        if (override) root.removeSubcomponent(override);
        master.addProperty(
          occurrenceProperty("exdate", master, occurrence as number, DEFAULT_TZ_FOR_DATES),
        );
      });
    },
  };
}

/** Exposed for tests. */
export const __test = { splitExternalId, markerOf, lastModifiedOf, isRecurringObject };
