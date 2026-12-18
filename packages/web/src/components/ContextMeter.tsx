import type { SessionState, UsageInfo } from "@argonium/shared";
import { ChartPie, Layers, Loader2 } from "lucide-react";
import { useState } from "react";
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
import { formatCurrency, formatNumber, formatPercent, formatTokens } from "@/lib/format";
import { sessionUsage } from "@/lib/tree-stats";
import { hitPercent, inputTokens, turnUsage } from "@/lib/usage";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { useContextBreakdown } from "./useContextBreakdown";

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

function UsageSection({ session, ledger }: { session: SessionState; ledger?: UsageInfo }) {
	const { t } = useTranslation();
	const items = useApp((s) => s.sessionStates[session.sessionId]?.items ?? session.items);
	const turn = turnUsage(items);
	const total = ledger ?? sessionUsage(items);
	function hit(usage: UsageInfo) {
		const percent = hitPercent(usage);
		return percent === undefined ? "—" : <span title={`${formatNumber(usage.cacheRead)} tokens`}>{percent}%</span>;
	}
	function price(usage: UsageInfo) {
		if (!(usage.costTotal > 0)) return <span title={t("context.noPrice")}>—</span>;
		return (
			<span title={`${String(usage.costTotal)} USD`}>
				{usage.costTotal < 0.001 ? "< $0.001" : formatCurrency(usage.costTotal)}
			</span>
		);
	}
	return (
		<>
			<DropdownMenuSeparator />
			<table className="w-full border-separate border-spacing-x-2 border-spacing-y-1.5 text-right text-xs tabular-nums">
				<thead>
					<tr>
						<th className="text-left font-normal text-muted-foreground">Tokens</th>
						<th className="font-medium">{t("context.turn")}</th>
						<th className="font-medium" title={ledger ? t("context.sessionHint") : undefined}>
							{t("context.session")}
						</th>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td className="text-left text-muted-foreground">{t("context.input")}</td>
						<td>{formatNumber(inputTokens(turn))}</td>
						<td>{formatNumber(inputTokens(total))}</td>
					</tr>
					<tr>
						<td className="text-left text-muted-foreground">{t("context.output")}</td>
						<td>{formatNumber(turn.output)}</td>
						<td>{formatNumber(total.output)}</td>
					</tr>
					<tr className="font-medium">
						<td className="text-left">{t("context.tokenTotal")}</td>
						<td>{formatNumber(turn.totalTokens)}</td>
						<td>{formatNumber(total.totalTokens)}</td>
					</tr>
					<tr>
						<td className="text-left text-muted-foreground">{t("context.cacheHit")}</td>
						<td>{hit(turn)}</td>
						<td>{hit(total)}</td>
					</tr>
					<tr>
						<td className="text-left text-muted-foreground">{t("context.cost")}</td>
						<td>{price(turn)}</td>
						<td>{price(total)}</td>
					</tr>
				</tbody>
			</table>
		</>
	);
}

/** Composer-toolbar indicator of how full the context window is, with a manual compaction action. */
export function ContextMeter({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const compact = useApp((s) => s.compact);
	const details = useApp(
		(s) => s.activeSessionId === session.sessionId && s.hasCapability("sessions.contextBreakdown"),
	);
	const [open, setOpen] = useState(false);
	const { snapshot } = useContextBreakdown(session, open && details);
	const usage = session.contextUsage;
	if (!usage) return null;
	const tokens = snapshot?.totalTokens ?? usage.tokens;
	const percent = snapshot?.percent ?? usage.percent;
	const tone =
		percent === null
			? "text-muted-foreground"
			: percent >= 85
				? "text-red-600 dark:text-red-400"
				: percent >= 60
					? "text-amber-600 dark:text-amber-400"
					: "text-muted-foreground";
	const canCompact = !session.compacting && session.status !== "running" && session.items.length > 0;
	const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={cn(
						"h-7 rounded-lg px-1.5 text-xs font-normal tabular-nums transition-colors hover:bg-muted/70",
						tone,
					)}
					aria-label={t("context.usage")}
					title={`${t("context.usage")}: ${percent === null ? "—" : formatPercent(percent, 1)}`}
				>
					{session.compacting ? <Loader2 className="animate-spin" /> : <Ring percent={percent ?? 0} />}
					{/* Quiet until it matters: the percentage shows once the window is filling up. */}
					{session.compacting
						? t("context.compacting")
						: percent !== null && percent >= 60 && <span>{formatPercent(percent, 1)}</span>}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-[19rem] max-w-[94vw]">
				<DropdownMenuLabel className="flex justify-between">
					<span>{t("context.window")}</span>
					{percent !== null && <span className="tabular-nums">{formatPercent(percent, 1)}</span>}
				</DropdownMenuLabel>
				<div className="space-y-1.5 px-2 pb-2 text-xs text-muted-foreground">
					<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
						<div className={cn("h-full rounded-full", barTone(percent))} style={{ width: `${clamped}%` }} />
					</div>
					<div className="flex justify-between gap-2">
						<span>{t("context.used")}</span>
						<span className="tabular-nums">
							{t("context.tokenUsage", {
								used:
									tokens === null
										? t("context.unknownUsage")
										: snapshot?.estimated
											? t("context.approx", { tokens: formatTokens(tokens) })
											: formatTokens(tokens),
								total: formatTokens(usage.contextWindow),
							})}
						</span>
					</div>
					{tokens !== null && (
						<div className="flex justify-between gap-2">
							<span>{t("context.remaining")}</span>
							<span className="tabular-nums">{formatTokens(Math.max(0, usage.contextWindow - tokens))}</span>
						</div>
					)}
				</div>
				<UsageSection session={session} ledger={snapshot?.sessionUsage} />
				{details && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={() => useSidePanel.getState().show("context")}>
							<ChartPie />
							{t("context.details")}
						</DropdownMenuItem>
					</>
				)}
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
