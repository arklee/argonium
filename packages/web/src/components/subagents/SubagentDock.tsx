import { ChevronRight, Hand, Inbox, Loader2, Square } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { isActiveSubagent } from "@/lib/subagents";
import type { SubagentList } from "./SubagentRow";

/**
 * Above the composer: one line saying how many subagents are active (the side panel's Subagents tab is where
 * they are listed and inspected), and results held for the next turn after the user stopped the parent.
 */
export function SubagentDock({
	records,
	open,
	busy,
	stopAll,
	deliver,
	sharedDock,
}: SubagentList & { sharedDock?: boolean }) {
	const { t } = useTranslation();
	const active = useMemo(
		() => (sharedDock ? [] : records.filter((r) => isActiveSubagent(r.status))),
		[records, sharedDock],
	);
	const held = records.filter((r) => r.delivery === "held").length;
	if (active.length === 0 && held === 0) return null;
	const running = active.filter((r) => r.status === "running").length;
	const waiting = active.filter((r) => r.status === "running" && r.waitingApproval).length;
	const only = active.length === 1 ? active[0] : undefined;
	const stop = only ? only.stop : stopAll;
	return (
		<div className="mb-2">
			<div className="overflow-hidden rounded-xl border bg-muted/30 text-xs text-muted-foreground">
				{active.length > 0 && (
					<div className="flex h-8 items-center gap-2 pr-1 pl-3">
						<button
							type="button"
							className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-foreground"
							onClick={() => open(only?.id)}
						>
							{waiting > 0 ? (
								<Hand className="size-3.5 shrink-0 text-amber-500" />
							) : (
								<Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
							)}
							<span className="truncate">
								{!only
									? t("subagents.dock.summary", { running, queued: active.length - running })
									: only.handle.toLowerCase() === only.description.trim().toLowerCase()
										? only.handle
										: t("subagents.dock.single", { name: only.handle, description: only.description })}
							</span>
							{waiting > 0 && (
								<span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-px text-[11px] text-amber-600 dark:text-amber-400">
									{t("subagents.dock.waitingApproval", { count: waiting })}
								</span>
							)}
							<span className="ml-auto flex shrink-0 items-center gap-0.5">
								{t("subagents.dock.view")}
								<ChevronRight className="size-3.5" />
							</span>
						</button>
						{stop && (
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								className="shrink-0 text-muted-foreground hover:text-destructive"
								title={only ? t("subagents.stopOne") : t("subagents.dock.stopAll")}
								aria-label={only ? t("subagents.stopOne") : t("subagents.dock.stopAll")}
								onClick={stop}
							>
								<Square className="size-2.5 fill-current" />
							</Button>
						)}
					</div>
				)}
				{held > 0 && (
					<div className="flex items-center gap-2 border-t px-3 py-1.5 first:border-t-0">
						<Inbox className="size-3.5 shrink-0" />
						<span className="min-w-0 flex-1 truncate">{t("subagents.dock.held", { count: held })}</span>
						<Button type="button" variant="outline" size="xs" disabled={busy || !deliver} onClick={deliver}>
							{t("subagents.dock.deliver")}
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}
