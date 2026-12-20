import type { PredictionReason, SessionState, UsageInfo } from "@argonium/shared";
import { ArrowDownLeft, ArrowUpRight, ChartPie, CircleDollarSign, Database, Layers, Loader2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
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
	const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
	return (
		<svg viewBox="0 0 16 16" className={cn("size-3.5 -rotate-90", className)} aria-hidden="true">
			<circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-foreground/15" />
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

function usageTextTone(percent: number | null): string {
	if (percent === null) return "text-muted-foreground";
	if (percent >= 85) return "text-red-600 dark:text-red-400";
	if (percent >= 60) return "text-orange-600 dark:text-orange-400";
	return "text-foreground/70";
}

function usageBarTone(percent: number | null): string {
	if (percent === null) return "bg-muted-foreground/40";
	if (percent >= 85) return "bg-red-500 dark:bg-red-400";
	if (percent >= 60) return "bg-orange-500 dark:bg-orange-400";
	return "bg-foreground/70";
}

function usageTrackTone(percent: number | null): string {
	if (percent === null) return "bg-foreground/[0.08]";
	if (percent >= 85) return "bg-red-500/15";
	if (percent >= 60) return "bg-orange-500/15";
	return "bg-foreground/[0.08]";
}

function formatCost(cost: number): string {
	if (cost <= 0) return "—";
	return cost < 0.001 ? `< ${formatCurrency(0.001)}` : formatCurrency(cost);
}

export interface ContextMeterPanelProps {
	session: SessionState;
	tokens: number | null;
	percent: number | null;
	estimated?: boolean;
	contextWindow: number;
	turn: UsageInfo;
	sessionTotal: UsageInfo;
	hasLedger?: boolean;
	details?: boolean;
	onShowDetails?: () => void;
	onCompact?: () => void;
}

export function ContextMeterPanel({
	session,
	tokens,
	percent,
	estimated,
	contextWindow,
	turn,
	sessionTotal,
	hasLedger,
	details,
	onShowDetails,
	onCompact,
}: ContextMeterPanelProps) {
	const { t } = useTranslation();
	const canCompact = !session.compacting && session.status !== "running" && session.items.length > 0;
	const clamped = percent !== null && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
	const turnHit = hitPercent(turn);
	const sessionHit = hitPercent(sessionTotal);
	const turnIn = inputTokens(turn);
	const sessionIn = inputTokens(sessionTotal);
	const percentClass = usageTextTone(percent);

	return (
		<>
			<div className="px-3.5 pt-3.5 pb-3 tabular-nums">
				<div className="flex items-baseline justify-between gap-2">
					<span className="text-[13px] font-medium text-foreground">{t("context.window")}</span>
					{percent !== null && (
						<span className={cn("text-[13px] font-semibold", percentClass)}>{formatPercent(percent, 1)}</span>
					)}
				</div>
				<div className={cn("mt-2 h-1.5 overflow-hidden rounded-full", usageTrackTone(percent))}>
					<div
						className={cn("h-full rounded-full transition-[width]", usageBarTone(percent))}
						style={{ width: `${clamped}%` }}
					/>
				</div>
				<div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
					{tokens === null ? (
						<span>{t("context.unknownUsage")}</span>
					) : (
						<>
							<span title={`${formatNumber(tokens)} / ${formatNumber(contextWindow)} tokens`}>
								{t("context.tokens", {
									tokens: t("context.tokenUsage", {
										used: estimated ? t("context.approx", { tokens: formatTokens(tokens) }) : formatTokens(tokens),
										total: formatTokens(contextWindow),
									}),
								})}
							</span>
							<span>
								{t("context.remaining")} {formatTokens(Math.max(0, contextWindow - tokens))}
							</span>
						</>
					)}
				</div>
			</div>

			<div className="border-t border-border/60 px-3.5 py-2.5 tabular-nums">
				<div className="grid grid-cols-[1fr_auto_auto] items-baseline gap-x-5 gap-y-1.5 text-xs">
					<span />
					<span className="text-right text-[11px] font-medium text-muted-foreground">{t("context.turn")}</span>
					<span
						className="text-right text-[11px] font-medium text-muted-foreground"
						title={hasLedger ? t("context.sessionHint") : undefined}
					>
						{t("context.session")}
					</span>

					<span className="flex items-center gap-1.5 text-muted-foreground">
						<ArrowDownLeft className="size-3.5 shrink-0 text-sky-500 dark:text-sky-400" />
						{t("context.input")}
					</span>
					<span className="text-right text-foreground" title={formatNumber(turnIn)}>
						{formatTokens(turnIn)}
					</span>
					<span className="text-right text-foreground" title={formatNumber(sessionIn)}>
						{formatTokens(sessionIn)}
					</span>

					<span className="flex items-center gap-1.5 text-muted-foreground">
						<ArrowUpRight className="size-3.5 shrink-0 text-violet-500 dark:text-violet-400" />
						{t("context.output")}
					</span>
					<span className="text-right text-foreground" title={formatNumber(turn.output)}>
						{formatTokens(turn.output)}
					</span>
					<span className="text-right text-foreground" title={formatNumber(sessionTotal.output)}>
						{formatTokens(sessionTotal.output)}
					</span>

					<span className="flex items-center gap-1.5 text-muted-foreground">
						<Database className="size-3.5 shrink-0 text-emerald-500 dark:text-emerald-400" />
						{t("context.cacheHit")}
					</span>
					<span
						className={cn(
							"text-right",
							turnHit !== undefined && turnHit >= 80 ? "text-emerald-600 dark:text-emerald-400" : "text-foreground",
						)}
						title={turnHit === undefined ? undefined : t("context.tokens", { tokens: formatNumber(turn.cacheRead) })}
					>
						{turnHit === undefined ? "—" : `${turnHit}%`}
					</span>
					<span
						className={cn(
							"text-right",
							sessionHit !== undefined && sessionHit >= 80
								? "text-emerald-600 dark:text-emerald-400"
								: "text-foreground",
						)}
						title={
							sessionHit === undefined
								? undefined
								: t("context.tokens", { tokens: formatNumber(sessionTotal.cacheRead) })
						}
					>
						{sessionHit === undefined ? "—" : `${sessionHit}%`}
					</span>

					<div className="col-span-3 my-0.5 border-t border-border/50" />

					<span className="flex items-center gap-1.5 text-muted-foreground">
						<CircleDollarSign className="size-3.5 shrink-0 text-amber-500 dark:text-amber-400" />
						{t("context.cost")}
					</span>
					<span
						className="text-right font-medium text-foreground"
						title={turn.costTotal > 0 ? `${turn.costTotal} USD` : t("context.noPrice")}
					>
						{formatCost(turn.costTotal)}
					</span>
					<span
						className="text-right font-medium text-foreground"
						title={sessionTotal.costTotal > 0 ? `${sessionTotal.costTotal} USD` : t("context.noPrice")}
					>
						{formatCost(sessionTotal.costTotal)}
					</span>
				</div>
			</div>

			{(details || !session.readOnly) && (
				<div className="border-t border-border/60 p-1.5">
					{details && (
						<DropdownMenuItem className="gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px]" onSelect={onShowDetails}>
							<ChartPie className="size-3.5 text-muted-foreground" />
							{t("context.details")}
						</DropdownMenuItem>
					)}
					{!session.readOnly && (
						<DropdownMenuItem
							className="gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px]"
							disabled={!canCompact}
							onSelect={onCompact}
						>
							<Layers className="size-3.5 text-muted-foreground" />
							<span>{t("context.compactNow")}</span>
							<span className="ml-auto text-[11px] text-muted-foreground">
								{session.status === "running" ? t("context.stopFirst") : t("context.compactDescription")}
							</span>
						</DropdownMenuItem>
					)}
				</div>
			)}
		</>
	);
}

/** Composer-toolbar indicator of how full the context window is, with a manual compaction action. */
export function ContextMeter({
	session,
	predictionReason,
}: {
	session: SessionState;
	predictionReason?: PredictionReason | "hidden";
}) {
	const { t } = useTranslation();
	const compact = useApp((s) => s.compact);
	const items = useApp((s) => s.sessionStates[session.sessionId]?.items ?? session.items);
	const details = useApp(
		(s) => s.activeSessionId === session.sessionId && s.hasCapability("sessions.contextBreakdown"),
	);
	const [open, setOpen] = useState(false);
	const { snapshot } = useContextBreakdown(session, open && details);
	const usage = session.contextUsage;
	if (!usage) return null;
	const tokens = snapshot?.totalTokens ?? usage.tokens;
	const percent = snapshot?.percent ?? usage.percent;
	const turn = turnUsage(items);
	const sessionTotal = snapshot?.sessionUsage ?? sessionUsage(items);

	return (
		<DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={cn(
						"h-7 gap-1.5 rounded-lg px-2 text-xs font-normal tabular-nums transition-colors hover:bg-muted/70",
						usageTextTone(percent),
					)}
					aria-label={t("context.usage")}
					title={`${t("context.usage")}: ${percent === null ? "—" : formatPercent(percent, 1)}`}
				>
					{session.compacting ? (
						<Loader2 className="size-3.5 animate-spin" />
					) : (
						<Ring percent={percent ?? 0} className={usageTextTone(percent)} />
					)}
					{/* Quiet until it matters: the percentage shows once the window is filling up. */}
					{session.compacting
						? t("context.compacting")
						: percent !== null && percent >= 60 && <span>{formatPercent(percent, 1)}</span>}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" sideOffset={8} className="w-[19rem] max-w-[94vw] overflow-hidden p-0 text-xs">
				<ContextMeterPanel
					session={session}
					tokens={tokens}
					percent={percent}
					estimated={snapshot?.estimated}
					contextWindow={usage.contextWindow}
					turn={turn}
					sessionTotal={sessionTotal}
					hasLedger={Boolean(snapshot?.sessionUsage)}
					details={details}
					onShowDetails={() => useSidePanel.getState().show("context")}
					onCompact={() => void compact()}
				/>
				{predictionReason && (
					<div className="border-t border-border/50 px-3 py-2 text-muted-foreground">
						{t(`context.prediction.${predictionReason}`)}
					</div>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
