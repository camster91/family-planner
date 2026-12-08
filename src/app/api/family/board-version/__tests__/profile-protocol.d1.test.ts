/** Route negotiation must preserve legacy readers and refuse a partial profile board (D1 harness). */
jest.mock("@/lib/recurringChores", () => ({
  topUpHouseholdSeries: jest.fn(async () => undefined),
}));
jest.mock("@/app/dashboard/today/board-snapshot", () => ({
  loadTodayBoard: jest.fn(),
}));

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import {
  deviceRequest,
  enableSharedDevice,
  disableSharedDevice,
  seedDevices,
} from "@/__tests__/helpers/device";
import { loadTodayBoard } from "@/app/dashboard/today/board-snapshot";
import * as personVersion from "../route";
import * as deviceToday from "@/app/api/device/today/route";

const load = jest.mocked(loadTodayBoard);

describe("board member protocol negotiation", () => {
  const d1 = useD1();
  beforeEach(() => {
    enableSharedDevice();
    seedDevices();
    load.mockReset();
    load.mockResolvedValue({
      version: "v1-owned",
      members: [],
      chores: [],
    } as any);
  });
  afterAll(() => disableSharedDevice());

  it("protocol 2 never authenticates an absent person or device", async () => {
    const before = snapshotRows(d1, { except: ["RateLimitEntry"] });
    expect(
      (await personVersion.GET(routeRequest("/api/family/board-version", { headers: { "X-Member-Protocol": "2" } }))).status,
    ).toBe(401);
    expect(
      (await deviceToday.GET(deviceRequest({ path: "/api/device/today", headers: { "X-Member-Protocol": "2" } }))).status,
    ).toBe(401);
    expect(load).not.toHaveBeenCalled();
    expect(snapshotRows(d1, { except: ["RateLimitEntry"] })).toEqual(before);
  });
});
