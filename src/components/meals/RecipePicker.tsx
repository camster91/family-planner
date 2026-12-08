"use client";

/**
 * Recipe picker for the meal modal (ADR-0007, #252).
 *
 * Lists the household's recipes from `GET /api/recipes` and lets a parent or
 * teen create one inline (`POST /api/recipes`, O-7). "No recipe" keeps the
 * meal free text, exactly as before recipes existed.
 *
 * It renders inside the meal modal's <form>, so the inline create is not a
 * nested form: its button is type="button" and Enter in its fields creates
 * the recipe instead of submitting the meal.
 */
import * as React from "react";
import { readRecipePickerPage } from "@/lib/recipe-picker-client";
import { Plus } from "lucide-react";
import type { MealRecipeSummary } from "@/lib/meal-slots";
import { useTranslation } from "@/i18n";
import { useRecipeExploreText } from "@/i18n/recipe-explore";
const OnlineRecipePicker = React.lazy(() =>
  import("./OnlineRecipePicker").then((module) => ({
    default: module.OnlineRecipePicker,
  })),
);
import { useRecipePresentationText } from "@/i18n/recipe-presentation";

// Creating a recipe is an explicit secondary action. Keep the full recipe
// editor out of the picker chunk until that action is chosen.
const RecipeQuickCreate = React.lazy(() =>
  import("./RecipeEditor").then((module) => ({
    default: module.RecipeEditor,
  })),
);

export type RecipeOption = MealRecipeSummary;

type LoadState = "loading" | "ready" | "error";

export function RecipePicker({
  value,
  onChange,
  onPlanImportedRecipe,
  planLabel,
  quickMeal,
  canCreate = true,
  initiallyOnline = false,
  initiallyQuick = false,
  initialRecipe,
  onCreatingChange,
  onEditingChange,
  disabled = false,
  isMutationPending,
}: {
  /** Selected recipe id, or null for a free-text meal. */
  value: string | null;
  onChange: (recipe: RecipeOption | null) => void;
  onPlanImportedRecipe?: (recipe: RecipeOption) => void;
  planLabel?: string;
  quickMeal?: React.ReactNode;
  /** Parents and teens may create recipes (O-7); the API enforces it. */
  canCreate?: boolean;
  /** Empty meal slots start with discovery; other pickers retain saved recipes. */
  initiallyOnline?: boolean;
  /** Open on the typed quick meal (needs `quickMeal`); Saved and Find online stay one tap away. */
  initiallyQuick?: boolean;
  /** The meal's current recipe, shown even before (or if) the list loads. */
  initialRecipe?: RecipeOption | null;
  /** Pending create blocks the owning meal form and dismissal. */
  onCreatingChange?: (pending: boolean) => void;
  /** Let the owning form keep a single submit action during online recipe review. */
  onEditingChange?: (editing: boolean) => void;
  /** Owning meal save/delete blocks selection and inline creation. */
  disabled?: boolean;
  /** Read synchronous ownership even from a pre-mutation event handler. */
  isMutationPending?: () => boolean;
}) {
  const { t } = useTranslation();
  const text = useRecipePresentationText();
  const exploreText = useRecipeExploreText();
  const [online, setOnline] = React.useState(initiallyOnline && canCreate);
  const [onlineVisited, setOnlineVisited] = React.useState(
    initiallyOnline && canCreate,
  );
  const [quick, setQuick] = React.useState(
    initiallyQuick && Boolean(quickMeal) && !(initiallyOnline && canCreate),
  );
  const onlineSaving = React.useRef(false);
  const [onlinePending, setOnlinePending] = React.useState(false);
  const [onlineEditing, setOnlineEditing] = React.useState(false);
  const reportOnlineSaving = (pending: boolean) => {
    onlineSaving.current = pending;
    setOnlinePending(pending);
    onCreatingChange?.(pending);
  };
  const selectId = React.useId();
  const statusId = React.useId();
  const [recipes, setRecipes] = React.useState<RecipeOption[]>(() =>
    initialRecipe ? [initialRecipe] : [],
  );
  const [state, setState] = React.useState<LoadState>("loading");
  const [creating, setCreating] = React.useState(false);
  React.useEffect(() => {
    onEditingChange?.(onlineEditing);
  }, [onlineEditing, onEditingChange]);

  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState<{ offset: number; trail: number[] }>({
    offset: 0,
    trail: [],
  });
  const [nextOffset, setNextOffset] = React.useState<number | null>(null);
  const [retry, setRetry] = React.useState(0);
  const [pinnedRecipe, setPinnedRecipe] = React.useState(initialRecipe ?? null);
  const sequence = React.useRef(0);
  const searchInputId = React.useId();

  const pageKey = { query, offset: page.offset, retry };
  const [shownPage, setShownPage] = React.useState(pageKey);
  if (
    shownPage.query !== query ||
    shownPage.offset !== page.offset ||
    shownPage.retry !== retry
  ) {
    setShownPage(pageKey);
    setState("loading");
  }
  React.useEffect(() => {
    const generation = ++sequence.current;
    const controller = new AbortController();
    // Debounce typing without downloading the rest of the household library.
    const timer = setTimeout(
      () => {
        void readRecipePickerPage(query.trim(), page.offset, controller.signal)
          .then((result) => {
            if (generation !== sequence.current) return;
            setRecipes(result.recipes);
            setNextOffset(result.nextOffset);
            setState("ready");
          })
          .catch(() => {
            if (generation === sequence.current) setState("error");
          });
      },
      query ? 250 : 0,
    );
    return () => {
      sequence.current++;
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, page.offset, retry]);

  const selectedRecipe =
    recipes.find((recipe) => recipe.id === value) ??
    (pinnedRecipe?.id === value ? pinnedRecipe : null) ??
    (initialRecipe?.id === value ? initialRecipe : null);
  const options =
    selectedRecipe && !recipes.some((recipe) => recipe.id === selectedRecipe.id)
      ? [selectedRecipe, ...recipes]
      : recipes;

  const handleSelect = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (disabled || isMutationPending?.()) return;
    const id = e.target.value;
    const recipe = id ? (options.find((r) => r.id === id) ?? null) : null;
    setPinnedRecipe(recipe);
    onChange(recipe);
  };

  const handleCreated = (recipe: RecipeOption) => {
    setRecipes((prev) =>
      [...prev.filter((r) => r.id !== recipe.id), recipe].sort((a, b) =>
        a.title.localeCompare(b.title),
      ),
    );
    setPinnedRecipe(recipe);
    setCreating(false);
    onChange(recipe);
  };

  let status: React.ReactNode = null;
  if (state === "loading") status = text("pickerLoading");
  else if (state === "error") status = text("pickerFailed");
  else if (recipes.length === 0 && query.trim())
    status = text("pickerNoMatches");
  else if (recipes.length === 0)
    status = canCreate ? text("pickerEmptyCreate") : text("pickerEmpty");

  return (
    <div className="space-y-2" data-testid="recipe-picker">
      {canCreate && (
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={exploreText("source")}
        >
          <button
            type="button"
            className={
              !online && !quick ? "btn-filled min-h-11" : "btn-tinted min-h-11"
            }
            aria-pressed={!online && !quick}
            disabled={disabled || onlinePending || creating || onlineEditing}
            onClick={() => {
              if (!onlineSaving.current && !isMutationPending?.()) {
                setQuick(false);
                setOnline(false);
              }
            }}
          >
            {quickMeal ? exploreText("saved") : exploreText("searchSaved")}
          </button>
          <button
            type="button"
            className={online ? "btn-filled min-h-11" : "btn-tinted min-h-11"}
            aria-pressed={online}
            disabled={disabled || onlinePending || creating || onlineEditing}
            onClick={() => {
              if (!onlineSaving.current && !isMutationPending?.()) {
                setQuick(false);
                setOnlineVisited(true);
                setOnline(true);
              }
            }}
          >
            {exploreText("findOnline")}
          </button>
          {quickMeal && (
            <button
              type="button"
              className={quick ? "btn-filled min-h-11" : "btn-tinted min-h-11"}
              aria-pressed={quick}
              disabled={disabled || onlinePending || creating || onlineEditing}
              onClick={() => {
                if (onlineSaving.current || isMutationPending?.()) return;
                setOnline(false);
                setQuick(true);
                onChange(null);
              }}
            >
              {exploreText("quickMeal")}
            </button>
          )}
        </div>
      )}
      {quickMeal && <div hidden={!quick}>{quickMeal}</div>}
      {onlineVisited && (
        <div hidden={!online}>
          <React.Suspense fallback={<p role="status">{t("common.loading")}</p>}>
            <OnlineRecipePicker
              planLabel={planLabel}
              onCreated={(recipe) => {
                handleCreated(recipe);
                setOnline(false);
                onPlanImportedRecipe?.(recipe);
              }}
              onEditingChange={setOnlineEditing}
              onSavingChange={reportOnlineSaving}
              disabled={disabled || !online}
              isMutationPending={isMutationPending}
            />
          </React.Suspense>
        </div>
      )}
      <div hidden={online || quick}>
        <label
          htmlFor={selectId}
          className="text-subhead text-label-secondary mb-1 block"
        >
          {text("pickerLabel")}
        </label>
        <input
          id={searchInputId}
          type="search"
          aria-label={text("pickerSearch")}
          placeholder={text("pickerSearch")}
          value={query}
          maxLength={120}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onChange={(event) => {
            if (disabled || isMutationPending?.()) return;
            if (selectedRecipe) setPinnedRecipe(selectedRecipe);
            setQuery(event.target.value);
            setPage({ offset: 0, trail: [] });
            setState("loading");
          }}
          className="input-apple min-h-[44px] w-full"
        />
        <div className="flex gap-2">
          <select
            id={selectId}
            value={value ?? ""}
            onChange={handleSelect}
            disabled={disabled}
            aria-describedby={status ? statusId : undefined}
            className="min-w-0 flex-1 input-apple min-h-[44px]"
          >
            <option value="">{text("noRecipe")}</option>
            {options.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
          {canCreate && !creating && (
            <button
              type="button"
              className="btn-tinted min-h-[44px] shrink-0"
              disabled={disabled}
              onClick={() => {
                if (disabled || isMutationPending?.()) return;
                setCreating(true);
              }}
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{text("newRecipe")}</span>
            </button>
          )}
        </div>
        {status && (
          <div className="flex flex-wrap items-center gap-2">
            <p
              id={statusId}
              role="status"
              className="text-footnote text-label-secondary"
            >
              {status}
            </p>
            {state === "error" && (
              <button
                type="button"
                onClick={() => {
                  if (disabled || isMutationPending?.()) return;
                  setState("loading");
                  setRetry((previous) => previous + 1);
                }}
                disabled={disabled}
                className="min-h-[44px] px-3 text-subhead text-[var(--accent-text)] underline-offset-2 hover:underline"
              >
                {text("retry")}
              </button>
            )}
          </div>
        )}
        {(page.trail.length > 0 || nextOffset !== null) && (
          <div
            className="flex flex-wrap gap-2"
            aria-label={text("pickerPages")}
            role="group"
          >
            <button
              type="button"
              className="btn-tinted min-h-[44px]"
              disabled={
                disabled || state !== "ready" || page.trail.length === 0
              }
              onClick={() => {
                if (
                  disabled ||
                  isMutationPending?.() ||
                  state !== "ready" ||
                  !page.trail.length
                )
                  return;
                if (selectedRecipe) setPinnedRecipe(selectedRecipe);
                setState("loading");
                setPage({
                  offset: page.trail[page.trail.length - 1],
                  trail: page.trail.slice(0, -1),
                });
              }}
            >
              {text("pickerPrevious")}
            </button>
            <button
              type="button"
              className="btn-tinted min-h-[44px]"
              disabled={disabled || state !== "ready" || nextOffset === null}
              onClick={() => {
                if (
                  disabled ||
                  isMutationPending?.() ||
                  state !== "ready" ||
                  nextOffset === null
                )
                  return;
                if (selectedRecipe) setPinnedRecipe(selectedRecipe);
                setState("loading");
                setPage({
                  offset: nextOffset,
                  trail: [...page.trail, page.offset],
                });
              }}
            >
              {text("pickerNext")}
            </button>
          </div>
        )}
        {creating && (
          <React.Suspense
            fallback={
              <p role="status" className="text-footnote text-label-secondary">
                {t("common.loading")}
              </p>
            }
          >
            <RecipeQuickCreate
              onCreated={handleCreated}
              onCancel={() => setCreating(false)}
              onSavingChange={reportOnlineSaving}
              disabled={disabled}
              isMutationPending={isMutationPending}
            />
          </React.Suspense>
        )}
      </div>
    </div>
  );
}
