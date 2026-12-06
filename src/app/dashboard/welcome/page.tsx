import { redirect } from "next/navigation";
import { getServerUser } from "@/lib/supabase/server";
import OnboardingFlow from "@/components/onboarding/OnboardingFlow";
import { readOnboardingStep } from "@/components/onboarding/onboarding-steps";

/**
 * The first run after the household exists: add people, three chores, a
 * calendar. Onboarding keeps its step here (`?step=people|chores|calendar`)
 * so a reload resumes it. No household yet: /dashboard starts at step 1.
 * Parents only; everyone else goes home.
 */
export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string | string[] }>;
}) {
  const sessionUser = await getServerUser();
  if (!sessionUser) return null;
  if (!sessionUser.family_id) redirect("/dashboard");
  if (sessionUser.role !== "parent") redirect("/dashboard");

  const { step } = await searchParams;
  return (
    <div className="flex min-h-[80vh] items-center justify-center">
      <OnboardingFlow userId={sessionUser.id} initialStep={readOnboardingStep(step)} />
    </div>
  );
}
