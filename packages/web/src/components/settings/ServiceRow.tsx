import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

/** A service's disclosure and optional enable switch are separate keyboard targets. */
export function ServiceRow({
	icon: Icon,
	title,
	summary,
	status,
	toggle,
	open,
	onOpenChange,
	triggerRef,
	children,
}: {
	icon: LucideIcon;
	title: ReactNode;
	summary: string;
	status?: ReactNode;
	toggle?: ReactNode;
	open?: boolean;
	onOpenChange: (open: boolean) => void;
	triggerRef?: Ref<HTMLButtonElement>;
	children: ReactNode;
}) {
	return (
		<Collapsible open={open} onOpenChange={onOpenChange}>
			<div className="@container flex items-center gap-3 py-1">
				<CollapsibleTrigger
					ref={triggerRef}
					className="group -ml-2 flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-3 text-left transition-colors outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring/50 @xs:gap-3"
				>
					<Icon className="size-[18px] shrink-0 text-muted-foreground" />
					<span className="min-w-0 flex-1">
						<span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:calc(var(--ui-font-size)+1px)] font-medium leading-5">
							{title}
						</span>
						<span
							className={cn("mt-0.5 block text-sm leading-5 text-muted-foreground", toggle && "truncate")}
							title={toggle ? summary : undefined}
						>
							{summary}
						</span>
					</span>
					{status}
					<ChevronRight className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]:rotate-90" />
				</CollapsibleTrigger>
				{toggle}
			</div>
			<CollapsibleContent className="pb-4 sm:pl-[30px]">
				<div className="@container border-t border-foreground/[0.06]">{children}</div>
			</CollapsibleContent>
		</Collapsible>
	);
}
