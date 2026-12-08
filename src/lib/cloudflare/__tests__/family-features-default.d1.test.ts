/**
 * Family.features column default on D1 (migration 0028): a household inserted
 * without a features blob stores "assistant":false, as PostgreSQL's default
 * does, so normalizeFeatures does not fall back to assistant's legacy ON.
 */
import { useD1 } from "@/__tests__/helpers/d1-harness";
import { normalizeFeatures } from "@/lib/features";

describe("Family.features default on D1", () => {
  const d1 = useD1();
  const stored = (id: string) =>
    JSON.parse(d1.get<{ features: string }>('SELECT features FROM "Family" WHERE id = ?', id)!.features);

  it("adds assistant:false to the column default", () => {
    d1.insert("Family", { id: "fdefault", name: "Default", invite_code: "fdefault-code" });
    const features = stored("fdefault");
    expect(features.assistant).toBe(false);
    expect(features.chores).toBe(true);
    expect(normalizeFeatures(features).assistant).toBe(false);
  });

  it("leaves an explicit blob as written, including one without assistant", () => {
    d1.insert("Family", { id: "fexplicit", name: "Explicit", invite_code: "fexplicit-code", features: { chores: false } });
    expect(stored("fexplicit")).toEqual({ chores: false });
    expect(normalizeFeatures(stored("fexplicit")).assistant).toBe(true);
    d1.insert("Family", { id: "fon", name: "On", invite_code: "fon-code", features: { assistant: true } });
    expect(stored("fon")).toEqual({ assistant: true });
  });
});
