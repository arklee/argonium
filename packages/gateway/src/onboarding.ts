import type { OnboardingState } from "@argonium/shared";

// The guide has its own schema. An application release never resets a user's choices.
export const ONBOARDING_VERSION = 2;
export function onboardingState(previous: OnboardingState | undefined, fresh: boolean): OnboardingState {
	if (previous && previous.version >= ONBOARDING_VERSION) return previous;
	const completedSteps = previous?.completedSteps?.filter((step) => step === "models" || step === "project") ?? [];
	return {
		version: ONBOARDING_VERSION,
		completedSteps,
		done: (previous?.done ?? !fresh) || (completedSteps.includes("models") && completedSteps.includes("project")),
	};
}
