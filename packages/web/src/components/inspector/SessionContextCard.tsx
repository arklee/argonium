import type { ContextBreakdownCategory, ContextBreakdownCategoryKey, SessionState } from "@argonium/shared";
import { ChevronDown, ChevronRight, Layers, Loader2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { formatCurrency, formatDuration, formatNumber, formatPercent, formatTokens, relativeTime } from "@/lib/format";
import type { SessionTrajectoryStats } from "@/lib/trajectory";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useInspectorResource, useTreeView } from "@/stores/tree-view";

const CATEGORY_COLORS: Record<ContextBreakdownCategoryKey, string> = {
	systemPrompt: "bg-slate-400 dark:bg-slate-500",
	memoryFiles: "bg-teal-500 dark:bg-teal-400",
	skills: "bg-violet-500 dark:bg-violet-400",
	systemTools: "bg-orange-500 dark:bg-orange-400",
	mcpTools: "bg-sky-500 dark:bg-sky-400",
	messages: "bg-emerald-500 dark:bg-emerald-400",
	autocompactBuffer: "bg-muted-foreground/25",
	freeSpace: "bg-transparent",
};

function usageTone(percent: number | null): string {
	if (percent === null) return "text-muted-foreground";
	if (percent >= 85) return "text-red-600 dark:text-red-400";
	if (percent >= 60) return "text-amber-600 dark:text-amber-400";
	return "text-foreground";
}

function barTone(percent: number | null): string {
	if (percent === null) return "bg-muted-foreground/40";
	if (percent >= 85) return "bg-red-500 dark:bg-red-400";
	if (percent >= 60) return "bg-amber-500 dark:bg-amber-400";
	return "bg-primary";
}

function formatShare(percent: number | null): string {
	return percent === null ? "—" : `${percent.toFixed(1)}%`;
}

function ItemList({ items }: { items: NonNullable<ContextBreakdownCategory["items"]> }) {
	return (
		<div className="mt-0.5 mb-1 ml-3.5 max-h-36 space-y-px overflow-y-auto border-l pl-2.5">
			{items.map((item) => (
				<div
					key={`${item.name}:${item.detail ?? ""}`}
					className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums"
					title={item.detail ?? item.name}
				>
					<span className="min-w-0 flex-1 truncate font-mono text-[10.5px]">{item.name}</span>
					<span className="shrink-0">~{formatTokens(item.tokens)}</span>
				</div>
			))}
		</div>
	);
}

function BreakdownRow({ category }: { category: ContextBreakdownCategory }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const items = category.items ?? [];
	const expandable = items.length > 0;
	const estimate = category.key !== "autocompactBuffer" && category.key !== "freeSpace";
	const label = (
		<>
			<span
				className={cn(
					"size-2 shrink-0 rounded-[3px]",
					CATEGORY_COLORS[category.key],
					category.key === "freeSpace" && "border border-border",
				)}
			/>
			<span className="truncate">{t(`inspector.breakdown.${category.key}`)}</span>
			{category.count !== undefined && category.count > 0 && (
				<span className="shrink-0 text-muted-foreground">{formatNumber(category.count)}</span>
			)}
			{expandable &&
				(open ? (
					<ChevronDown className="size-3 shrink-0 text-muted-foreground" />
				) : (
					<ChevronRight className="size-3 shrink-0 text-muted-foreground opacity-0 group-hover/row:opacity-100" />
				))}
		</>
	);
	return (
		<div>
			<div className="group/row flex items-center gap-2 py-0.5 text-xs tabular-nums">
				{expandable ? (
					<button
						type="button"
						aria-expanded={open}
						onClick={() => setOpen((v) => !v)}
						className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-foreground/90 hover:text-foreground"
					>
						{label}
					</button>
				) : (
					<span className="flex min-w-0 flex-1 items-center gap-1.5 text-foreground/90">{label}</span>
				)}
				<span className="shrink-0 text-foreground/80">
					{estimate ? "~" : ""}
					{formatTokens(category.tokens)}
				</span>
				<span className="w-11 shrink-0 text-right text-[11px] text-muted-foreground">
					{formatShare(category.percent)}
				</span>
			</div>
			{open && <ItemList items={items} />}
		</div>
	);
}

/**
 * Context usage and session totals at the top of the inspector.
 * - `full`: usage line, segmented bar (click for the breakdown), headroom, one-line session summary.
 * - `compact`: a single usage line, used while a turn or step is open so the detail gets the space.
 */
export function SessionContextCard({
	session,
	stats,
	variant = "full",
	defaultBreakdownOpen = false,
}: {
	session: SessionState;
	stats: SessionTrajectoryStats;
	variant?: "full" | "compact";
	defaultBreakdownOpen?: boolean;
}) {
	const { t } = useTranslation();
	const compact = useApp((s) => s.compact);
	useInspectorResource(variant === "full" ? session.sessionId : undefined, "context");
	const breakdown = useTreeView((s) => s.breakdowns[session.sessionId]);
	const [breakdownOpen, setBreakdownOpen] = useState(defaultBreakdownOpen);
	const [deferredOpen, setDeferredOpen] = useState(false);

	const usage = session.contextUsage;
	const percent = usage?.percent ?? breakdown?.percent ?? null;
	const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
	const tokensText = usage
		? `${usage.tokens === null ? "—" : formatTokens(usage.tokens)} / ${formatTokens(usage.contextWindow)}`
		: undefined;

	if (variant === "compact") {
		return (
			<div className="flex items-center gap-2 border-b px-3 py-1.5 text-[11px] tabular-nums">
				<span className={cn("shrink-0 font-medium", usageTone(percent))}>
					{percent !== null ? formatPercent(percent) : "—"}
				</span>
				<div className="h-1 min-w-10 flex-1 overflow-hidden rounded-full bg-muted">
					<div className={cn("h-full rounded-full", barTone(percent))} style={{ width: `${clamped}%` }} />
				</div>
				{tokensText && <span className="shrink-0 text-muted-foreground">{tokensText}</span>}
			</div>
		);
	}

	const canCompact =
		!session.readOnly && !session.compacting && session.status !== "running" && session.items.length > 0;
	const lastCompactionAt = breakdown?.lastCompactionAt ?? stats.lastCompactionAt;
	const segments = breakdown?.categories.filter((c) => c.key !== "freeSpace" && c.percent !== null && c.percent > 0);
	const hasBreakdown = Boolean(breakdown && breakdown.categories.length > 0);
	const remaining =
		breakdown?.autocompact.enabled && breakdown.autocompact.remainingTokens !== null
			? breakdown.autocompact.remainingTokens
			: undefined;
	const totals = stats.usage;

	const summary: string[] = [
		t("inspector.activityValue", {
			turns: formatNumber(stats.turnCount),
			calls: formatNumber(stats.llmCallCount),
			tools: formatNumber(stats.toolCallCount),
		}),
	];
	if (stats.cacheHitPercent !== undefined)
		summary.push(t("inspector.metaCache", { percent: String(stats.cacheHitPercent) }));
	if (totals && totals.costTotal > 0) summary.push(formatCurrency(totals.costTotal));
	if (stats.totalDurationMs > 0) summary.push(formatDuration(stats.totalDurationMs));

	const bar = (
		<div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
			{segments && segments.length > 0 ? (
				segments.map((cat) => (
					<div
						key={cat.key}
						style={{ width: `${Math.max(0.5, cat.percent ?? 0)}%` }}
						title={`${t(`inspector.breakdown.${cat.key}`)} ~${formatTokens(cat.tokens)} (${formatShare(cat.percent)})`}
						className={cn("h-full", CATEGORY_COLORS[cat.key])}
					/>
				))
			) : (
				<div className={cn("h-full rounded-full", barTone(percent))} style={{ width: `${clamped}%` }} />
			)}
		</div>
	);

	return (
		<div className="flex min-h-24 flex-col gap-2 overflow-y-auto border-b px-3 pt-2.5 pb-2 text-xs">
			<div className="flex items-center gap-2 tabular-nums">
				<span className={cn("font-semibold", usageTone(percent))}>
					{percent !== null
						? t("inspector.usedPercent", { percent: formatPercent(percent) })
						: t("context.unknownUsage")}
				</span>
				{tokensText && <span className="text-muted-foreground">{tokensText}</span>}
				<span className="flex-1" />
				{!session.readOnly && (
					<Button
						variant="ghost"
						size="xs"
						disabled={!canCompact}
						onClick={() => void compact()}
						title={session.status === "running" ? t("context.stopFirst") : t("context.compactDescription")}
						className="-mr-1.5 h-6 gap-1 px-1.5 text-[11px] text-muted-foreground"
					>
						{session.compacting ? <Loader2 className="size-3 animate-spin" /> : <Layers className="size-3" />}
						<span>{session.compacting ? t("context.compacting") : t("inspector.compact")}</span>
					</Button>
				)}
			</div>

			{hasBreakdown ? (
				<button
					type="button"
					aria-expanded={breakdownOpen}
					onClick={() => setBreakdownOpen((v) => !v)}
					className="block w-full cursor-pointer rounded-full py-0.5 transition-opacity hover:opacity-80"
					title={t("inspector.breakdownTitle")}
				>
					{bar}
				</button>
			) : (
				bar
			)}

			<div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
				<span className="min-w-0 flex-1 truncate">
					{[
						remaining !== undefined ? t("inspector.untilAutocompact", { tokens: formatTokens(remaining) }) : undefined,
						lastCompactionAt !== undefined
							? t("inspector.lastCompacted", { time: relativeTime(lastCompactionAt) })
							: undefined,
					]
						.filter(Boolean)
						.join(" · ")}
				</span>
				{hasBreakdown && (
					<button
						type="button"
						aria-expanded={breakdownOpen}
						onClick={() => setBreakdownOpen((v) => !v)}
						className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 transition-colors hover:bg-muted/60 hover:text-foreground"
					>
						{breakdownOpen ? t("inspector.hideBreakdown") : t("inspector.showBreakdown")}
						<ChevronDown className={cn("size-3 transition-transform", !breakdownOpen && "-rotate-90")} />
					</button>
				)}
			</div>

			{breakdownOpen && breakdown && (
				<div className="min-h-12 max-h-52 space-y-0.5 overflow-y-auto rounded-lg bg-muted/40 px-2.5 py-2">
					{breakdown.categories.map((cat) => (
						<BreakdownRow key={cat.key} category={cat} />
					))}
					{breakdown.deferredTools && breakdown.deferredTools.count > 0 && (
						<div className="mt-1 border-t pt-1">
							<button
								type="button"
								aria-expanded={deferredOpen}
								onClick={() => setDeferredOpen((v) => !v)}
								className="flex w-full items-center gap-1.5 py-0.5 text-left text-xs text-muted-foreground tabular-nums hover:text-foreground"
								title={
									breakdown.mode.foldedToolCount
										? t("inspector.foldedToolsHint", { count: breakdown.mode.foldedToolCount })
										: undefined
								}
							>
								<ChevronRight className={cn("size-3 shrink-0 transition-transform", deferredOpen && "rotate-90")} />
								<span className="min-w-0 flex-1 truncate">
									{breakdown.mode.foldedToolCount
										? t("inspector.foldedToolsLabel", { count: breakdown.deferredTools.count })
										: t("inspector.deferredToolsLabel", { count: breakdown.deferredTools.count })}
								</span>
								<span className="shrink-0">~{formatTokens(breakdown.deferredTools.tokens)}</span>
							</button>
							{deferredOpen && <ItemList items={breakdown.deferredTools.items} />}
						</div>
					)}
					<p className="pt-1 text-[10.5px] text-muted-foreground">
						{t("inspector.breakdownFootnote", { mode: breakdown.mode.label })}
					</p>
				</div>
			)}

			<p
				className="text-[11px] leading-4 text-muted-foreground tabular-nums"
				title={
					totals
						? `${t("inspector.tokensInOut")}: ${formatTokens(totals.input)} / ${formatTokens(totals.output)}`
						: undefined
				}
			>
				{summary.join(" · ")}
			</p>
		</div>
	);
}
