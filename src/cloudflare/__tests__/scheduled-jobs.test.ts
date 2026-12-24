import {
  SCHEDULED_CRON_PATH,
  runScheduledJobs,
  scheduledOrigin,
} from "../scheduled-jobs";

type Env = { CRON_SECRET?: string; JWT_SECRET?: string; NEXT_PUBLIC_APP_URL?: string };

function recordingRouter(response: Response | Error) {
  const requests: Request[] = [];
  return {
    requests,
    router: {
      async fetch(request: Request, _env: Env) {
        requests.push(request);
        if (response instanceof Error) throw response;
        return response;
      },
    },
  };
}

describe("scheduled cron jobs", () => {
  it("posts to the recurring-chores route with the cron secret", async () => {
    const { router, requests } = recordingRouter(new Response("{}", { status: 200 }));
    const log = jest.fn();
    const result = await runScheduledJobs(
      router,
      { CRON_SECRET: "s3cret", NEXT_PUBLIC_APP_URL: "https://herewoven.com" },
      log,
    );

    expect(result).toEqual({ ran: true, status: 200 });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("POST");
    expect(requests[0].url).toBe(`https://herewoven.com${SCHEDULED_CRON_PATH}`);
    expect(requests[0].headers.get("x-cron-secret")).toBe("s3cret");
    expect(log).toHaveBeenCalledWith("info", "scheduled_jobs.finished", {
      path: SCHEDULED_CRON_PATH,
      status: 200,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("s3cret");
  });

  it("does nothing when neither secret is set", async () => {
    for (const secret of [undefined, "", "   "]) {
      const { router, requests } = recordingRouter(new Response("{}"));
      const log = jest.fn();
      const result = await runScheduledJobs(router, { CRON_SECRET: secret }, log);
      expect(result).toEqual({ ran: false });
      expect(requests).toHaveLength(0);
      expect(log).toHaveBeenCalledWith("warn", "scheduled_jobs.skipped", {
        reason: "cron_secret_unset",
      });
    }
  });

  it("derives the secret from JWT_SECRET when CRON_SECRET is unset", async () => {
    const base = ["jwt", "test", "value"].join("-");
    const { router, requests } = recordingRouter(new Response("{}"));
    const log = jest.fn();
    const result = await runScheduledJobs(router, { JWT_SECRET: base }, log);
    expect(result).toEqual({ ran: true, status: 200 });
    const sent = requests[0].headers.get("x-cron-secret");
    expect(sent).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(log.mock.calls)).not.toContain(sent);

    const own = recordingRouter(new Response("{}"));
    await runScheduledJobs(own.router, { CRON_SECRET: "own", JWT_SECRET: base }, log);
    expect(own.requests[0].headers.get("x-cron-secret")).toBe("own");
  });

  it("logs a failed route status without the body", async () => {
    const { router } = recordingRouter(new Response("household detail", { status: 500 }));
    const log = jest.fn();
    const result = await runScheduledJobs(router, { CRON_SECRET: "x" }, log);
    expect(result).toEqual({ ran: true, status: 500 });
    expect(log).toHaveBeenCalledWith("warn", "scheduled_jobs.finished", {
      path: SCHEDULED_CRON_PATH,
      status: 500,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("household detail");
  });

  it("logs and survives a thrown router error", async () => {
    const { router } = recordingRouter(new TypeError("pool down"));
    const log = jest.fn();
    await expect(runScheduledJobs(router, { CRON_SECRET: "x" }, log)).resolves.toEqual({
      ran: true,
    });
    expect(log).toHaveBeenCalledWith("warn", "scheduled_jobs.failed", {
      path: SCHEDULED_CRON_PATH,
      error: "TypeError",
    });
  });

  it("addresses the configured app origin, falling back to herewoven.com", () => {
    expect(scheduledOrigin({ NEXT_PUBLIC_APP_URL: "https://herewoven.com/x" })).toBe(
      "https://herewoven.com",
    );
    expect(scheduledOrigin({ NEXT_PUBLIC_APP_URL: "not a url" })).toBe("https://herewoven.com");
    expect(scheduledOrigin({})).toBe("https://herewoven.com");
  });
});
