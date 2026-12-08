import { z } from "zod";
import {
  timelineQuery
} from "./timeline-contract";
const cursorSchema = z
  .object({
    at: z.string().datetime(),
    id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    stream: z.enum(["activity", "audit"]),
    source: timelineQuery.shape.source,
  })
  .strict();
type Cursor = z.infer<typeof cursorSchema>;

export class TimelineAccessError extends Error {
  constructor(readonly status: 401 | 403) {
    super("Timeline unavailable");
  }
}
export function decodeTimelineCursor(
  raw: string | undefined,
  source: string,
): Cursor | null {
  if (!raw) return null;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(raw) || raw.length > 400) throw new Error();
    const result = cursorSchema.parse(
      JSON.parse(Buffer.from(raw, "base64url").toString("utf8")),
    );
    if (
      result.source !== source ||
      new Date(result.at).toISOString() !== result.at
    )
      throw new Error();
    return result;
  } catch {
    throw new Error("INVALID_TIMELINE_CURSOR");
  }
}
