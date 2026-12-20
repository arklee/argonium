import { cn } from "@/lib/utils";

export function ShimmerText({ children, timer, className }: { children: string; timer?: string; className?: string }) {
	// Reserve two digits per unit without changing the localized display.
	const timerWidth = timer?.replace(/\d+/g, "00");
	return (
		<span className={cn("flex min-w-0 items-center gap-2 truncate text-muted-foreground", className)}>
			{children && <span className="argon-shimmer truncate">{children}</span>}
			{timer && (
				<span className="grid shrink-0 font-mono fs-code tabular-nums opacity-70">
					<span
						className="invisible col-start-1 row-start-1 before:content-[attr(data-text)]"
						aria-hidden="true"
						data-text={timerWidth}
					/>
					<span className="col-start-1 row-start-1">{timer}</span>
				</span>
			)}
		</span>
	);
}
