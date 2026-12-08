"use client";
import { formatDateTime } from "@/lib/date-time-format";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { readRecipeJson } from "@/lib/recipe-read-client";
import { Dialog } from "@/components/ui/dialog";
import { RecipeDetail } from "@/components/meals/RecipeDetail";
import { useTranslation } from "@/i18n";
import { useRecipePresentationText } from "@/i18n/recipe-presentation";
import { mealRecipeSnapshot } from "@/lib/meal-recipe-history-contract";
const reply = z.discriminatedUnion("state", [
  z
    .object({
      batchId: z.string(),
      state: z.literal("recorded"),
      capturedAt: z.string().datetime(),
      snapshot: mealRecipeSnapshot,
    })
    .strict(),
  z
    .object({
      batchId: z.string(),
      state: z.enum(["not-prepared", "not-recorded"]),
    })
    .strict(),
]);
export function PreparedRecipe({ batchId }: { batchId: string }) {
  const { locale } = useTranslation();
  const text = useRecipePresentationText();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<z.infer<typeof reply> | null>(null);
  const generation = useRef(0);
  const request = useRef<AbortController | null>(null);
  const [shownBatch, setShownBatch] = useState(batchId);
  if (shownBatch !== batchId) {
    setShownBatch(batchId);
    setOpen(false);
    setResult(null);
  }
  useEffect(() => {
    generation.current++;
    return () => {
      generation.current++;
      request.current?.abort();
    };
  }, [batchId]);
  async function load() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const own = ++generation.current;
    setOpen(true);
    setLoading(true);
    setFailed(false);
    setResult(null);
    try {
      const parsed = reply.parse(await readRecipeJson(
        `/api/meals/bulk/${encodeURIComponent(batchId)}/recipe`,
        controller.signal, { timeoutMs: 10000 },
      ));
      if (parsed.batchId !== batchId) throw new Error();
      if (own === generation.current) setResult(parsed);
    } catch {
      if (own === generation.current) setFailed(true);
    } finally {
      if (own === generation.current) setLoading(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="btn-tinted min-h-[44px]"
        onClick={() => void load()}
      >
        {text("preparedUsed")}
      </button>
      <Dialog
        open={open}
        title={text("preparedTitle")}
        description={text("preparedDescription")}
        variant="form"
        closeLabel={text("close")}
        onClose={() => {
          generation.current++;
          request.current?.abort();
          setLoading(false);
          setOpen(false);
        }}
      >
        {loading && <p role="status">{text("preparedLoading")}</p>}
        {failed && (
          <div role="alert">
            <p>
              {text("preparedFailed")}
            </p>
            <button
              type="button"
              className="btn-secondary min-h-[44px]"
              onClick={() => void load()}
            >
              {text("retry")}
            </button>
          </div>
        )}
        {result?.state === "not-recorded" && (
          <p>
            {text("preparedNotRecorded")}
          </p>
        )}
        {result?.state === "not-prepared" && (
          <p>
            {text("preparedNotPrepared")}
          </p>
        )}
        {result?.state === "recorded" && (
          <>
            <p className="text-footnote text-label-secondary">
              {text("preparedRecordedAt", { date: formatDateTime(result.capturedAt, locale) })}
            </p>
            <RecipeDetail recipe={result.snapshot.recipe} />
          </>
        )}
      </Dialog>
    </>
  );
}
