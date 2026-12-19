import { cn } from "@/lib/utils";

/** The highlight is decorative. Keep a single real text node for selection and assistive technology. */
export function ShimmerText({ children, className }: { children: string; className?: string }) {
	return (
		<span className={cn("argon-shimmer relative min-w-0 truncate text-muted-foreground", className)}>
			{children}
			<span aria-hidden="true" data-text={children} />
		</span>
	);
}
