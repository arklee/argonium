import type { SessionState, UsageInfo } from "@argonium/shared";
import { ArrowDownLeft, ArrowUpRight, ChartPie, Database, Layers, Loader2 } from "lucide-react";
import { type ReactNode, useState } from "react";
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
			<circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-muted-foreground/40" />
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

function usageTone(percent: number | null): string {
	if (percent === null) return "text-muted-foreground";
	if (percent >= 85) return "text-red-600 dark:text-red-400";
	if (percent >= 60) return "text-amber-600 dark:text-amber-400";
	return "text-primary";
}

function UsageSections({ session, ledger }: { session: SessionState; ledger?: UsageInfo }) {
	const { t } = useTranslation();
	const items = useApp((s) => s.sessionStates[session.sessionId]?.items ?? session.items);
	return (
		<>
			<UsageSection label={t("context.turn")} usage={turnUsage(items)} />
			<UsageSection
				label={t("context.session")}
				hint={ledger ? t("context.sessionHint") : undefined}
				usage={ledger ?? sessionUsage(items)}
			/>
		</>
	);
}

function Metric({ icon, label, value, hint }: { icon: ReactNode; label: string; value: string; hint?: string }) {
	return (
		<div className="text-center">
			<dt className="flex items-center justify-center gap-1 text-muted-foreground">
				{icon}
				{label}
			</dt>
			<dd className="mt-0.5 text-sm leading-tight font-medium" title={hint}>
				{value}
			</dd>
		</div>
	);
}

function UsageSection({ label, hint, usage }: { label: string; hint?: string; usage: UsageInfo }) {
	const { t } = useTranslation();
	const hit = hitPercent(usage);
	const cost = usage.costTotal;
	return (
		<div className="space-y-1.5 py-2.5 text-xs tabular-nums">
			<DropdownMenuLabel className="flex flex-wrap items-baseline justify-between gap-x-2 p-0 font-normal">
				<span className="flex items-baseline gap-1.5 text-sm font-medium text-foreground">
					<span className="min-w-[3em]" title={hint}>
						{label}
					</span>
					<span className="text-[1.15em] font-semibold" title={t("context.tokenTotal")}>
						{formatNumber(usage.totalTokens)}
					</span>
				</span>
				<span className="flex items-baseline gap-1.5">
					{t("context.cost")}
					<span className="font-medium text-foreground" title={cost > 0 ? `${cost} USD` : t("context.noPrice")}>
						{cost > 0 ? (cost < 0.001 ? `< ${formatCurrency(0.001)}` : formatCurrency(cost)) : "—"}
					</span>
				</span>
			</DropdownMenuLabel>
			<dl className="grid grid-cols-[repeat(3,1fr)] divide-x">
				<Metric
					icon={<ArrowDownLeft className="size-[1.15em] text-primary" />}
					label={t("context.input")}
					value={formatNumber(inputTokens(usage))}
				/>
				<Metric
					icon={<ArrowUpRight className="size-[1.15em] text-violet-600 dark:text-violet-400" />}
					label={t("context.output")}
					value={formatNumber(usage.output)}
				/>
				<Metric
					icon={<Database className="size-[1em] text-teal-600 dark:text-teal-400" />}
					label={t("context.cacheHit")}
					value={hit === undefined ? "—" : `${hit}%`}
					hint={hit === undefined ? undefined : t("context.tokens", { tokens: formatNumber(usage.cacheRead) })}
				/>
			</dl>
		</div>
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
	const tone = usageTone(percent);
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
					{session.compacting ? <Loader2 className="animate-spin" /> : <Ring percent={percent ?? 0} className={tone} />}
					{/* Quiet until it matters: the percentage shows once the window is filling up. */}
					{session.compacting
						? t("context.compacting")
						: percent !== null && percent >= 60 && <span>{formatPercent(percent, 1)}</span>}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-[25em] max-w-[94vw] text-sm">
				<div className="space-y-1.5 rounded-lg bg-primary/6 px-2.5 py-2 text-xs tabular-nums">
					<DropdownMenuLabel className="flex flex-wrap items-baseline gap-x-2 p-0">
						<span className="text-sm font-medium text-foreground">{t("context.window")}</span>
						<span className="font-normal">{t("context.tokenUnit")}</span>
						{percent !== null && (
							<span className={cn("ml-auto text-[1.4em] font-semibold", tone)}>{formatPercent(percent, 1)}</span>
						)}
					</DropdownMenuLabel>
					<div className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
						<div className={cn("h-full rounded-full bg-current", tone)} style={{ width: `${clamped}%` }} />
					</div>
					<div className="flex flex-wrap justify-between gap-x-2">
						<span>
							<span className="mr-1 text-muted-foreground">{t("context.used")}</span>
							{t("context.tokenUsage", {
								used:
									tokens === null
										? "—"
										: snapshot?.estimated
											? t("context.approx", { tokens: formatTokens(tokens) })
											: formatTokens(tokens),
								total: formatTokens(usage.contextWindow),
							})}
						</span>
						{tokens === null ? (
							<span className="text-muted-foreground">{t("context.unknownUsage")}</span>
						) : (
							<span>
								<span className="mr-1 text-muted-foreground">{t("context.remaining")}</span>
								{formatTokens(Math.max(0, usage.contextWindow - tokens))}
							</span>
						)}
					</div>
				</div>
				<div className="divide-y px-2.5">
					<UsageSections session={session} ledger={snapshot?.sessionUsage} />
				</div>
				{(details || !session.readOnly) && <DropdownMenuSeparator className="mt-0" />}
				{details && (
					<DropdownMenuItem className="px-2.5 py-1.5" onSelect={() => useSidePanel.getState().show("context")}>
						<ChartPie />
						{t("context.details")}
					</DropdownMenuItem>
				)}
				{!session.readOnly && (
					<DropdownMenuItem className="px-2.5 py-1.5" disabled={!canCompact} onSelect={() => void compact()}>
						<Layers />
						<div className="flex flex-wrap items-baseline gap-x-2">
							<div>{t("context.compactNow")}</div>
							<div className="text-xs text-muted-foreground">
								{session.status === "running" ? t("context.stopFirst") : t("context.compactDescription")}
							</div>
						</div>
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
