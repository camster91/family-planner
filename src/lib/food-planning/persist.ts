/** A refused reviewed food write carrying its canonical result; the HTTP
 * adapter (./http.ts) answers with that result. */
import { type EffectResult } from "../idempotency";

export class FoodWriteRefused extends Error {
  constructor(readonly result: EffectResult) {
    super("Food plan save refused");
  }
}
