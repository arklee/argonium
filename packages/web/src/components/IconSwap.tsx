import { Animate } from "@openai/apps-sdk-ui/components/Transition";
import { type ComponentType, memo } from "react";
import { cn } from "@/lib/utils";

export type Glyph = ComponentType<{ className?: string }>;

/** Keep the slot still, including on first mount when scrolling back through history. */
export const IconSwap = memo(function IconSwap({
	icon: Icon,
	state,
	className,
	tone,
}: {
	icon: Glyph;
	state: string;
	className?: string;
	tone?: string;
}) {
	return (
		<Animate
			className={cn("size-3.5 shrink-0", className)}
			transitionClassName="size-full"
			preventInitialTransition
			initial={{ scale: 0.75, opacity: 0 }}
			enter={{ scale: 1, duration: 160, timingFunction: "ease-out" }}
			exit={{ scale: 0.75, duration: 120, timingFunction: "ease-in" }}
		>
			<Icon key={state} aria-hidden="true" className={cn("size-full", tone)} />
		</Animate>
	);
});
