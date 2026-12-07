/**
 * The first run's steps: 1 name the household, 2 add people, 3 three chores,
 * 4 a calendar; then Today. From step 2 on the household exists, so those
 * steps have an address (/dashboard/welcome?step=…) to come back to.
 */
export const ONBOARDING_STEPS = [1, 2, 3, 4] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

const NAMES = { 2: "people", 3: "chores", 4: "calendar" } as const;
type StepName = (typeof NAMES)[keyof typeof NAMES];

export function onboardingStepPath(step: OnboardingStep): string {
  return step === 1 ? "/dashboard" : `/dashboard/welcome?step=${NAMES[step]}`;
}

/** `?step=` to a step for an existing household; unknown or missing: people. */
export function readOnboardingStep(value: string | string[] | undefined): Exclude<OnboardingStep, 1> {
  const name = Array.isArray(value) ? value[0] : value;
  const entry = (Object.entries(NAMES) as [string, StepName][]).find(([, n]) => n === name);
  return entry ? (Number(entry[0]) as Exclude<OnboardingStep, 1>) : 2;
}
