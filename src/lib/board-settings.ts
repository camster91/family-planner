/**
 * Today board settings (#262, #271, #274): member colours, the opt-in weather
 * place, the calm display and the shared-tablet writes switch.
 *
 * One implementation for both doors so validation and writes cannot drift:
 *
 * - `/api/family/board-settings` (parent person session, audience `person`);
 * - `/api/device/elevated/board-settings` (a paired tablet with a parent's
 *   elevation, audience `device`, SHARED_DEVICE.md §6.4).
 *
 * The device audience never sees or sets photos (O-15: photos stay off paired
 * tablets; `display.photoIds` is refused by its schema and `uploads` is not
 * read) and never receives the stored coordinates of the weather place, only
 * its label (§9.1: no coordinates on the device).
 */
import { z } from "zod";
import {
  MEMBER_COLOR_KEYS,
  isMemberColorKey,
  resolveMemberColors,
} from "@/lib/member-colors";
import {
  isWeatherEnabled,
  isWeatherUnit,
  type WeatherUnit,
} from "@/lib/weather/board-weather";
import {
  isValidLatitude,
  isValidLongitude
} from "@/lib/weather/open-meteo";
import {
  AMBIENT_IDLE_CHOICES,
  BOARD_VIEWS,
  MAX_AMBIENT_PHOTOS,
  boardViewFrom,
  idleMinutesFrom,
  isAmbientIdleChoice,
  isClockTime,
  nightHoursFrom,
} from "@/lib/ambient";
import {
  CHORE_PHOTO_FILENAME_RE,
  CHORE_PHOTO_PATH_PREFIX,
} from "@/lib/chore-photo-contract";
import { isSharedDeviceEnabled } from "@/lib/device-cookies";

export type BoardSettingsAudience = "person" | "device";

// A client or a transaction: the routes apply a patch and its audit row in one transaction (#285).
const chorePhotoPath = (filename: string) =>
  `${CHORE_PHOTO_PATH_PREFIX}${filename}`;

const clockSchema = z
  .string()
  .refine(isClockTime, "Use a 24-hour time like 21:30");

const placeSchema = z.object({
  label: z.string().trim().min(1).max(80),
  latitude: z.number().refine(isValidLatitude, "Latitude out of range"),
  longitude: z.number().refine(isValidLongitude, "Longitude out of range"),
});

const weatherSchema = z
  .object({
    enabled: z.boolean().optional(),
    place: placeSchema.nullable().optional(),
    unit: z.enum(["celsius", "fahrenheit"]).optional(),
  })
  .strict();

const memberColorsSchema = z
  .record(z.string().min(1).max(64), z.enum(MEMBER_COLOR_KEYS).nullable())
  .refine((v) => Object.keys(v).length <= 50, "Too many members");

const idleMinutesSchema = z
  .number()
  .int()
  .refine(
    isAmbientIdleChoice,
    `Choose one of ${AMBIENT_IDLE_CHOICES.join(", ")} minutes`,
  );

const nightSchema = z
  .object({ start: clockSchema, end: clockSchema })
  .strict()
  .refine(
    (v) => v.start !== v.end,
    "Night hours need different start and end times",
  )
  .nullable();

const deviceWritesSchema = z.object({ enabled: z.boolean() }).strict();

const personPatchSchema = z
  .object({
    weather: weatherSchema.optional(),
    memberColors: memberColorsSchema.optional(),
    display: z
      .object({
        idleMinutes: idleMinutesSchema.optional(),
        night: nightSchema.optional(),
        view: z.enum(BOARD_VIEWS).optional(),
        photoIds: z
          .array(z.string().min(1).max(64))
          .max(
            MAX_AMBIENT_PHOTOS,
            `Choose at most ${MAX_AMBIENT_PHOTOS} photos`,
          )
          .optional(),
      })
      .strict()
      .optional(),
    deviceWrites: deviceWritesSchema.optional(),
  })
  .strict();

/** Same as the person schema without photos: a tablet can never choose photos (O-15). */
const devicePatchSchema = z
  .object({
    weather: weatherSchema.optional(),
    memberColors: memberColorsSchema.optional(),
    display: z
      .object({
        idleMinutes: idleMinutesSchema.optional(),
        night: nightSchema.optional(),
        view: z.enum(BOARD_VIEWS).optional(),
      })
      .strict()
      .optional(),
    deviceWrites: deviceWritesSchema.optional(),
  })
  .strict();

export type BoardSettingsPatch = z.infer<typeof personPatchSchema>;

/** Top-level sections a patch touched, for the fixed-vocabulary audit (no values). */
export type BoardSettingsSection =
  "weather" | "memberColors" | "display" | "deviceWrites";

export function parseBoardSettingsPatch(
  body: unknown,
  audience: BoardSettingsAudience,
):
  | { ok: true; patch: BoardSettingsPatch; sections: BoardSettingsSection[] }
  | { ok: false; error: string } {
  const parsed = (
    audience === "device" ? devicePatchSchema : personPatchSchema
  ).safeParse(body);
  if (!parsed.success)
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid settings",
    };
  const patch = parsed.data as BoardSettingsPatch;
  const sections = (
    ["weather", "memberColors", "display", "deviceWrites"] as const
  ).filter((k) => patch[k] !== undefined);
  return { ok: true, patch, sections };
}

export type BoardSettingsFamily = {
  weather_enabled: boolean;
  weather_latitude: number | null;
  weather_longitude: number | null;
  weather_label: string | null;
  weather_unit: string;
  ambient_idle_minutes: number;
  night_start: string | null;
  night_end: string | null;
  /** Optional for snapshots read before the column existed. */
  board_view?: string | null;
  device_writes_enabled: boolean;
  ambient_photo_ids?: string[];
};
export function projectBoardSettings(
  family: BoardSettingsFamily | null,
  members: { id: string; name: string; board_color: string | null }[],
  uploads: { id: string; filename: string; created_at: Date }[],
  audience: BoardSettingsAudience,
) {
  const isDevice = audience === "device";
  const colors = resolveMemberColors(members);
  const hasPlace =
    !!family &&
    isValidLatitude(family.weather_latitude) &&
    isValidLongitude(family.weather_longitude) &&
    !!family.weather_label;
  const unit: WeatherUnit = isWeatherUnit(family?.weather_unit)
    ? (family!.weather_unit as WeatherUnit)
    : "celsius";
  const place = hasPlace
    ? isDevice
      ? { label: family!.weather_label! }
      : {
          label: family!.weather_label!,
          latitude: family!.weather_latitude!,
          longitude: family!.weather_longitude!,
        }
    : null;
  const displayBase = {
    idleMinutes: idleMinutesFrom(family?.ambient_idle_minutes),
    idleChoices: [...AMBIENT_IDLE_CHOICES],
    night: nightHoursFrom(family?.night_start, family?.night_end),
    view: boardViewFrom(family?.board_view),
  };
  return {
    weather: {
      available: isWeatherEnabled(),
      enabled: Boolean(family?.weather_enabled),
      place,
      unit,
    },
    members: members.map((m) => ({
      id: m.id,
      name: m.name,
      color: colors.get(m.id)!,
      custom: isMemberColorKey(m.board_color),
    })),
    display: isDevice
      ? displayBase
      : {
          ...displayBase,
          photoIds:
            (family as { ambient_photo_ids?: string[] } | null)
              ?.ambient_photo_ids ?? [],
          uploads: uploads
            .filter((u) => CHORE_PHOTO_FILENAME_RE.test(u.filename))
            .map((u) => ({
              id: u.id,
              url: chorePhotoPath(u.filename),
              createdAt: u.created_at.toISOString(),
            })),
        },
    // Shared-tablet writes (#274, SHARED_DEVICE.md §9.2): default off, the
    // household's own choice. `available` is the server kill switch.
    deviceWrites: {
      available: isSharedDeviceEnabled(),
      enabled: Boolean(family?.device_writes_enabled),
    },
  };
}

export type BoardSettingsError = { status: 400 | 409; error: string };
// ---------------------------------------------------------------------------
// What a patch actually changed (#285 review): the household audit history
// records only sections whose persisted values differ before and after the
// patch, both read inside the same transaction. A no-op section
// (`{ weather: {} }`), a resubmitted value or a retry changes nothing and is
// not recorded.

const SECTION_COLUMNS = {
  weather: [
    "weather_enabled",
    "weather_latitude",
    "weather_longitude",
    "weather_label",
    "weather_unit",
  ],
  display: [
    "ambient_idle_minutes",
    "night_start",
    "night_end",
    "board_view",
    "ambient_photo_ids",
  ],
  deviceWrites: ["device_writes_enabled"],
} as const;

export type BoardSettingsSnapshot = {
  family: Record<string, unknown> | null;
  colors: Array<{ id: string; board_color: string | null }>;
};

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Sections whose persisted values differ between two snapshots, in a fixed order. */
export function changedBoardSections(
  before: BoardSettingsSnapshot,
  after: BoardSettingsSnapshot,
): BoardSettingsSection[] {
  const differs = (cols: readonly string[]) =>
    cols.some((c) => !sameValue(before.family?.[c], after.family?.[c]));
  const out: BoardSettingsSection[] = [];
  if (differs(SECTION_COLUMNS.weather)) out.push("weather");
  if (!sameValue(before.colors, after.colors)) out.push("memberColors");
  if (differs(SECTION_COLUMNS.display)) out.push("display");
  if (differs(SECTION_COLUMNS.deviceWrites)) out.push("deviceWrites");
  return out;
}
