import { Check, GitFork, Tag } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { relativeTime } from "@/lib/format";
import type { BranchOption } from "@/lib/trajectory";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useTreeView } from "@/stores/tree-view";

/**
 * Compact pill rendered on branch split points so users can inspect and switch
 * sibling branches without a 2D canvas.
 */
export function BranchPill({
	sessionId,
	siblings,
	activeIndex,
	disabled,
}: {
	sessionId: string;
	siblings: readonly BranchOption[];
	activeIndex: number;
	disabled: boolean;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const navigateSessionTree = useApp((s) => s.navigateSessionTree);
	const loadTree = useTreeView((s) => s.loadTree);

	const switchBranch = async (option: BranchOption) => {
		if (option.isActive || disabled) return;
		setOpen(false);
		const result = await navigateSessionTree(sessionId, { targetId: option.latestLeafEntryId });
		if (result && !result.cancelled) {
			await loadTree(sessionId);
		}
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					onClick={(e) => e.stopPropagation()}
					className={cn(
						"inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-colors",
						open
							? "border-primary/40 bg-primary/10 text-primary"
							: "border-border/80 bg-background/80 text-muted-foreground hover:border-primary/30 hover:text-foreground",
					)}
					title={t("inspector.branchCount", { count: siblings.length })}
				>
					<GitFork className="size-2.5" />
					<span>
						{activeIndex + 1}/{siblings.length}
					</span>
				</button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-72 p-1.5" onClick={(e) => e.stopPropagation()}>
				<div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">{t("inspector.switchBranch")}</div>
				<div className="max-h-60 space-y-0.5 overflow-y-auto">
					{siblings.map((option, idx) => (
						<button
							key={option.nodeId}
							type="button"
							disabled={disabled && !option.isActive}
							onClick={() => void switchBranch(option)}
							className={cn(
								"flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
								option.isActive ? "bg-primary/10 text-foreground" : "hover:bg-muted/70 disabled:opacity-50",
							)}
						>
							<span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[10px] tabular-nums">
								{option.isActive ? <Check className="size-3 text-primary" /> : idx + 1}
							</span>
							<div className="min-w-0 flex-1">
								<div className="truncate font-medium">{option.preview || t("tree.emptyTurn")}</div>
								<div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground tabular-nums">
									<span>{t("inspector.branchTurns", { count: option.turnCount })}</span>
									{option.timestamp > 0 && <span>· {relativeTime(option.timestamp)}</span>}
									{option.label && (
										<span className="inline-flex items-center gap-0.5 text-primary">
											<Tag className="size-2.5" />
											{option.label}
										</span>
									)}
								</div>
							</div>
						</button>
					))}
				</div>
			</PopoverContent>
		</Popover>
	);
}
