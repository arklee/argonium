import { cn } from "@/lib/utils";

/** Keep the highlight in sync with the label and timer without duplicating selectable text. */
export function ShimmerText({ children, timer, className }: { children: string; timer?: string; className?: string }) {
	// Reserve two digits per unit without changing the localized display.
	const timerWidth = timer?.replace(/\d+/g, "00");
	const row = (highlight: boolean) => (
		<span className="flex items-center gap-2">
			{children && (
				<span className="truncate" data-text={highlight ? children : undefined}>
					{!highlight && children}
				</span>
			)}
			{timer && (
				<span className={cn("grid shrink-0 font-mono fs-code tabular-nums", !highlight && "text-muted-foreground/70")}>
					<span className="invisible col-start-1 row-start-1" aria-hidden="true" data-text={timerWidth} />
					<span className="col-start-1 row-start-1" data-text={highlight ? timer : undefined}>
						{!highlight && timer}
					</span>
				</span>
			)}
		</span>
	);
	return (
		<span className={cn("argon-shimmer relative min-w-0 truncate text-muted-foreground", className)}>
			{row(false)}
			<span aria-hidden="true" className="hidden">
				{row(true)}
			</span>
		</span>
	);
}
