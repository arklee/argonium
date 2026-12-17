import type { SessionState, UsageInfo } from "@argonium/shared";
import { Layers, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatCurrency, formatPercent, formatTokens } from "@/lib/format";
import { cacheHitPercent, sessionUsage } from "@/lib/tree-stats";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";

function Ring({ percent, className }: { percent: number; className?: string }) {
	const r = 6;
	const c = 2 * Math.PI * r;
	const clamped = Math.max(0, Math.min(100, percent));
	return (
		<svg viewBox="0 0 16 16" className={cn("size-4 -rotate-90", className)} aria-hidden="true">
			<circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-muted-foreground/70" />
			<circle
				cx="8"
				cy="8"
				r={r}
				fill="none"
				strokeWidth="2.5"
				strokeLinecap="round"
				stroke={clamped ? "currentColor" : "none"}
				strokeDasharray={`${(clamped / 100) * c} ${c}`}
			/>
		</svg>
	);
}

function barTone(percent: number | null): string {
	if (percent === null) return "bg-muted-foreground/40";
	if (percent >= 85) return "bg-red-500 dark:bg-red-400";
	if (percent >= 60) return "bg-amber-500 dark:bg-amber-400";
	return "bg-primary";
}

function UsageTotalText({ usage }: { usage: Pick<UsageInfo, "totalTokens" | "costTotal"> }) {
	const { t } = useTranslation();
	const tokens = formatTokens(usage.totalTokens);
	return usage.costTotal > 0
		? t("context.tokensWithCost", { tokens, cost: formatCurrency(usage.costTotal) })
		: t("context.tokens", { tokens });
}

/** Only scan the transcript while the dropdown is mounted. */
function UsageSection({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const items = useApp((s) => s.sessionStates[session.sessionId]?.items ?? session.items);
	const total = sessionUsage(items);
	const last = session.lastUsage;
	const hasSession = total.totalTokens > 0 || total.costTotal > 0;
	const hasLast = Boolean(last && (last.totalTokens > 0 || last.costTotal > 0));
	if (!hasSession && !hasLast) return null;

	const sessionHit = cacheHitPercent(total);
	const lastHit = last ? cacheHitPercent(last) : undefined;
	const showLastHit = Boolean(
		last && (lastHit !== undefined || (sessionHit !== undefined && last.input + last.cacheRead + last.cacheWrite > 0)),
	);

	return (
		<>
			<DropdownMenuSeparator />
			<div className="space-y-2.5 px-2 py-2 text-xs text-muted-foreground">
				{hasSession && (
					<div className="space-y-1">
						<div className="font-medium text-foreground">{t("context.session")}</div>
						<div className="flex justify-between gap-2">
							<span>{t("context.total")}</span>
							<span className="tabular-nums">
								<UsageTotalText usage={total} />
							</span>
						</div>
						{sessionHit !== undefined && (
							<div className="flex justify-between gap-2">
								<span>{t("context.cacheHit")}</span>
								<span className="tabular-nums text-emerald-600 dark:text-emerald-400">
									{sessionHit}% ({formatTokens(total.cacheRead)})
								</span>
							</div>
						)}
					</div>
				)}
				{hasLast && last && (
					<div className="space-y-1">
						<div className="font-medium text-foreground">{t("context.lastRequest")}</div>
						<div className="flex justify-between gap-2">
							<span>{t("context.total")}</span>
							<span className="tabular-nums">
								<UsageTotalText usage={last} />
							</span>
						</div>
						{showLastHit && (
							<div className="flex justify-between gap-2">
								<span>{t("context.cacheHit")}</span>
								<span className="tabular-nums">
									{lastHit ?? 0}% ({formatTokens(last.cacheRead)})
								</span>
							</div>
						)}
					</div>
				)}
			</div>
		</>
	);
}

/** Composer-toolbar indicator of how full the context window is, with a manual compaction action. */
export function ContextMeter({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const compact = useApp((s) => s.compact);
	const usage = session.contextUsage;
	if (!usage) return null;
	const percent = usage.percent;
	const tone =
		percent === null
			? "text-muted-foreground"
			: percent >= 85
				? "text-red-600 dark:text-red-400"
				: percent >= 60
					? "text-amber-600 dark:text-amber-400"
					: "text-muted-foreground";
	const canCompact = !session.compacting && session.items.length > 0;
	const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={cn(
						"h-7 rounded-lg px-1.5 text-xs font-normal tabular-nums transition-colors hover:bg-muted/70",
						tone,
					)}
					aria-label={t("context.usage")}
					title={`${t("context.usage")}: ${percent === null ? "—" : formatPercent(percent)}`}
				>
					{session.compacting ? <Loader2 className="animate-spin" /> : <Ring percent={percent ?? 0} />}
					{/* Quiet until it matters: the percentage shows once the window is filling up. */}
					{session.compacting
						? t("context.compacting")
						: percent !== null && percent >= 60 && <span>{formatPercent(percent)}</span>}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-64">
				<DropdownMenuLabel className="flex justify-between">
					<span>{t("context.window")}</span>
					{percent !== null && <span className="tabular-nums">{formatPercent(percent)}</span>}
				</DropdownMenuLabel>
				<div className="space-y-1.5 px-2 pb-2 text-xs text-muted-foreground">
					<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
						<div className={cn("h-full rounded-full", barTone(percent))} style={{ width: `${clamped}%` }} />
					</div>
					<div className="flex justify-between gap-2">
						<span>{t("context.used")}</span>
						<span className="tabular-nums">
							{t("context.tokenUsage", {
								used: usage.tokens === null ? t("context.unknownUsage") : formatTokens(usage.tokens),
								total: formatTokens(usage.contextWindow),
							})}
						</span>
					</div>
					{usage.tokens !== null && (
						<div className="flex justify-between gap-2">
							<span>{t("context.remaining")}</span>
							<span className="tabular-nums">{formatTokens(Math.max(0, usage.contextWindow - usage.tokens))}</span>
						</div>
					)}
				</div>
				<UsageSection session={session} />
				{!session.readOnly && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem disabled={!canCompact} onSelect={() => void compact()}>
							<Layers />
							<div>
								<div>{t("context.compactNow")}</div>
								<div className="text-xs text-muted-foreground">
									{session.status === "running" ? t("context.stopFirst") : t("context.compactDescription")}
								</div>
							</div>
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
