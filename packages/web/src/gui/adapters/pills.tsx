import type { ComposerPillEntry, ComposerPillView, GuiUi, PillTone, SessionScope } from "@argonium/gui-sdk";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { RenderBoundary } from "@/components/RenderBoundary";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const TONE_ICON_CLASS: Record<PillTone, string> = {
	default: "text-muted-foreground",
	accent: "text-primary",
	success: "text-emerald-500",
	warning: "text-amber-500",
	danger: "text-destructive",
};

function PillTrigger({ view, Icon }: { view: ComposerPillView; Icon: GuiUi["Icon"] }) {
	const tone = view.tone ?? "default";
	const hasMenu = Boolean(view.popover || view.items?.length);
	return (
		<span className="inline-flex min-w-0 items-center gap-1.5">
			{view.icon && <Icon name={view.icon} className={cn("size-3.5 shrink-0", TONE_ICON_CLASS[tone])} />}
			<span className="truncate">{view.label}</span>
			{hasMenu && <ChevronDown className="size-3 shrink-0 text-muted-foreground" />}
		</span>
	);
}

const pillClass = (active?: boolean) =>
	cn(
		"inline-flex h-6 max-w-56 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50",
		active
			? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15"
			: "border-border bg-muted/50 text-foreground hover:bg-muted",
	);

export function PillView({
	scope,
	entry,
	Icon,
}: {
	scope: SessionScope;
	entry: ComposerPillEntry;
	Icon: GuiUi["Icon"];
}) {
	const [open, setOpen] = useState(false);
	const view = entry.usePill(scope);
	if (!view) return null;

	const title = view.title ?? view.label;

	if (view.popover) {
		const PopoverBody = view.popover;
		return (
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<button
						type="button"
						title={title}
						aria-label={title}
						aria-pressed={view.active}
						className={pillClass(view.active)}
					>
						<PillTrigger view={view} Icon={Icon} />
					</button>
				</PopoverTrigger>
				<PopoverContent align="start" side="top" className="w-72 p-3">
					<RenderBoundary fallback={() => null}>
						<PopoverBody scope={scope} close={() => setOpen(false)} />
					</RenderBoundary>
				</PopoverContent>
			</Popover>
		);
	}

	if (view.items && view.items.length > 0) {
		return (
			<DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
				<DropdownMenuTrigger asChild>
					<button
						type="button"
						title={title}
						aria-label={title}
						aria-pressed={view.active}
						className={pillClass(view.active)}
					>
						<PillTrigger view={view} Icon={Icon} />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" side="top" className="min-w-48">
					{view.items.map((item) => {
						const itemTone = item.tone ?? "default";
						return (
							<DropdownMenuItem
								key={item.id}
								disabled={item.disabled}
								onSelect={() => {
									setOpen(false);
									item.onSelect?.();
								}}
								className="flex items-start gap-2"
							>
								{item.icon && (
									<Icon name={item.icon} className={cn("mt-0.5 size-3.5 shrink-0", TONE_ICON_CLASS[itemTone])} />
								)}
								<div className="min-w-0 flex-1">
									<div className="truncate font-medium">{item.label}</div>
									{item.description && <div className="truncate text-xs text-muted-foreground">{item.description}</div>}
								</div>
							</DropdownMenuItem>
						);
					})}
				</DropdownMenuContent>
			</DropdownMenu>
		);
	}

	return (
		<button
			type="button"
			title={title}
			aria-label={title}
			aria-pressed={view.active}
			onClick={() => view.onClick?.()}
			className={pillClass(view.active)}
		>
			<PillTrigger view={view} Icon={Icon} />
		</button>
	);
}
