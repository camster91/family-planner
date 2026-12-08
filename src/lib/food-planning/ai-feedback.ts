/** Optional fixed-vocabulary counts, never prompts/recipes or save outcomes.
 * One signed suggestion permits one decision. Receipt + opt-in aggregate share
 * a transaction; a lost reply/retry cannot count twice or change the decision. */
import {
  createHmac,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { getJwtSecret } from "../auth";
import { canonicalRequestJson } from "../idempotency-request-json";
import {
  foodAiFeedbackTicket
} from "./ai-contract";
import type { FoodPlanActor } from "./server";
const ACTION = "food-ai.feedback.v1";
const TTL = 10 * 60000;
const mac = (owner: FoodPlanActor, payload: string, key: string) =>
  createHmac("sha256", key)
    .update(
      canonicalRequestJson([
        ACTION,
        owner.userId,
        owner.familyId,
        owner.role,
        owner.generation,
        payload,
      ]),
    )
    .digest("hex");
export function issueFoodAiFeedback(
  owner: FoodPlanActor,
  now = Date.now(),
  key = getJwtSecret(),
) {
  const payload = `faf1.${now}.${randomUUID()}`;
  return foodAiFeedbackTicket.parse(`${payload}.${mac(owner, payload, key)}`);
}
export function readFoodAiFeedback(
  ticket: string,
  owner: FoodPlanActor,
  now = Date.now(),
  key = getJwtSecret(),
) {
  const parsed = foodAiFeedbackTicket.parse(ticket),
    parts = parsed.split(".");
  const payload = parts.slice(0, 3).join("."),
    issued = Number(parts[1]);
  const actual = Buffer.from(parts[3], "hex"),
    expected = Buffer.from(mac(owner, payload, key), "hex");
  if (
    !Number.isFinite(now) ||
    now < issued ||
    now >= issued + TTL ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    throw new Error("Food feedback unavailable");
  return { nonce: parts[2], issued };
}
