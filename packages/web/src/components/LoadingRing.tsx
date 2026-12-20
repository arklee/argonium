import { LoadingIndicator } from "@openai/apps-sdk-ui/components/Indicator";
import { cn } from "@/lib/utils";

/** Align even late arrivals to the document clock, without per-frame JS or React updates. */
export function LoadingRing({ className, label }: { className?: string; label?: string }) {
	return (
		<LoadingIndicator
			aria-hidden={label ? undefined : true}
			aria-label={label}
			role={label ? "img" : undefined}
			className={cn("argon-loading-ring size-4 shrink-0", className)}
			strokeWidth={1.5}
			onAnimationStart={({ currentTarget, animationName }) => {
				for (const animation of currentTarget.getAnimations()) {
					if (animation instanceof CSSAnimation && animation.animationName === animationName) {
						animation.startTime = 0;
					}
				}
			}}
		/>
	);
}
