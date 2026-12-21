/** @jest-environment jsdom */

import "@testing-library/jest-dom";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaidJobsPanel } from "../PaidJobsPanel";

function response(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

const kid = (overrides: Record<string, unknown> = {}) => ({
  id: "kid-1",
  name: "Sam",
  avatar_url: null,
  jobs: [],
  unpaid_cents: 0,
  earned_this_week_cents: 0,
  jars: { spend_cents: 0, save_cents: 0, share_cents: 0 },
  last_payday: null,
  ...overrides,
});

afterEach(() => jest.restoreAllMocks());

it("shows a kid their jobs with prices, this week's earnings and three jars, in words", async () => {
  const user = userEvent.setup();
  const writes: Array<{ url: string; body: unknown }> = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      writes.push({ url, body: JSON.parse(init.body as string) });
      return response({ chore: { id: "job-open", status: "completed" } });
    }
    return response({
      role: "kid",
      payday_weekday: 0,
      kids: [
        kid({
          earned_this_week_cents: 150,
          unpaid_cents: 50,
          jars: { spend_cents: 300, save_cents: 200, share_cents: 25 },
          jobs: [
            { id: "job-wait", kid_id: "kid-1", title: "Line up shoes", price_cents: 25, status: "waiting", sent_back_reason: null },
            { id: "job-open", kid_id: "kid-1", title: "Match socks", price_cents: 25, status: "open", sent_back_reason: "Have another go" },
          ],
        }),
      ],
    });
  }) as unknown as typeof fetch;

  render(<PaidJobsPanel locale="en" role="child" />);
  expect(await screen.findByRole("heading", { name: "My paid jobs" })).toBeInTheDocument();
  expect(screen.getByText("Earned this week").nextSibling).toHaveTextContent("$1.50");
  expect(screen.getByText("Waiting for payday").nextSibling).toHaveTextContent("50¢");
  for (const [jar, amount] of [["Spend", "$3.00"], ["Save", "$2.00"], ["Share", "25¢"]]) {
    expect(screen.getByText(jar).nextSibling).toHaveTextContent(amount);
  }
  expect(screen.getByText("Done. A parent will check it.")).toBeInTheDocument();
  expect(screen.getByText("Have another go: Have another go")).toBeInTheDocument();
  // No parent controls for a kid.
  expect(screen.queryByRole("button", { name: /Payday done/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "I did it" }));
  await waitFor(() => expect(writes).toEqual([{ url: "/api/chores/complete", body: { choreId: "job-open" } }]));
});

it("lets a parent record payday only when the jar split adds up to the total", async () => {
  const user = userEvent.setup();
  const writes: Array<{ url: string; body: unknown; key: string | null }> = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      writes.push({ url, body: JSON.parse(init.body as string), key: (init.headers as Record<string, string>)["Idempotency-Key"] ?? null });
      return response({ payday: { id: "p1" } }, true, 201);
    }
    return response({ role: "parent", payday_weekday: 0, kids: [kid({ unpaid_cents: 150 })] });
  }) as unknown as typeof fetch;

  render(<PaidJobsPanel locale="en" role="parent" />);
  await user.click(await screen.findByRole("button", { name: /Payday done/ }));
  const dialog = screen.getByRole("dialog");
  const spend = within(dialog).getByLabelText("Spend (¢)");
  const save = within(dialog).getByLabelText("Save (¢)");
  const share = within(dialog).getByLabelText("Share (¢)");
  const confirm = within(dialog).getByRole("button", { name: "Record payday" });

  await user.clear(spend);
  await user.type(spend, "100");
  await user.clear(save);
  await user.type(save, "100");
  expect(within(dialog).getByText("Too much. Take some out of a jar.")).toBeInTheDocument();
  expect(confirm).toBeDisabled();

  await user.clear(spend);
  await user.type(spend, "70");
  await user.clear(save);
  await user.type(save, "60");
  await user.clear(share);
  await user.type(share, "20");
  expect(confirm).toBeEnabled();
  await user.click(confirm);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    url: "/api/allowance/payday",
    body: { kid_id: "kid-1", total_cents: 150, spend_cents: 70, save_cents: 60, share_cents: 20 },
  });
  expect(writes[0].key).toEqual(expect.any(String));
});
