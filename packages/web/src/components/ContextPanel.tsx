import type { ContextBreakdownCategory, SessionState } from "@argonium/shared";
import { ChevronRight, Layers, Loader2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { formatNumber, formatPercent, formatTokens, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useActiveSession, useApp } from "@/stores/app";

import { useContextBreakdown } from "./useContextBreakdown";

const colors = {
	messages: "bg-sky-500",
	toolCalls: "bg-teal-500",
	systemPrompt: "bg-violet-400",
	memoryFiles: "bg-amber-500",
	skills: "bg-pink-400",
	systemTools: "bg-indigo-400",
	mcpTools: "bg-orange-400",
};
type Category = keyof typeof colors;
const keys = Object.keys(colors) as Category[];
const sections = {
	user: "user",
	assistant: "assistant",
	thinking: "thinking",
	base: "base",
	role: "role",
	environment: "environment",
	"agent-types": "agentTypes",
	plan_mode: "planMode",
} as const;

function BreakdownRow({ name, group }: { name: Category; group?: ContextBreakdownCategory }) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);
	const items = group?.items;
	const canOpen = !!items?.length && name !== "memoryFiles";
	const open = canOpen && expanded;
	return (
		<div>
			<button
				type="button"
				aria-expanded={canOpen ? open : undefined}
				disabled={!canOpen}
				onClick={() => setExpanded(!expanded)}
				className={cn(
					"flex w-full items-center gap-2.5 rounded-lg px-2 py-2.5 text-left text-sm enabled:hover:bg-muted",
					!group && "text-muted-foreground",
				)}
			>
				<span
					className={cn("size-2 shrink-0 rounded-full", group ? colors[name] : "border border-muted-foreground/50")}
				/>
				<span className="min-w-0 flex-1 truncate">{t(`context.${name}`)}</span>
				{group ? (
					<span title={`${formatNumber(group.tokens)} tokens`} className="tabular-nums">
						{formatTokens(group.tokens)}
					</span>
				) : (
					<span className="text-xs">{t("context.emptyCategory")}</span>
				)}
				<ChevronRight
					className={cn(
						"size-3.5 text-muted-foreground transition-transform",
						!canOpen && "invisible",
						open && "rotate-90",
					)}
				/>
			</button>
			{open && (
				<ul className="mb-2 ml-3 space-y-2 border-l py-1 pr-8 pl-4 text-xs text-muted-foreground">
					{items.map(({ name: label, tokens }) => {
						const translation =
							(name === "messages" || name === "systemPrompt") && Object.hasOwn(sections, label)
								? sections[label as keyof typeof sections]
								: undefined;
						return (
							<li key={label} className="flex gap-2">
								<span title={label} className="min-w-0 flex-1 truncate">
									{translation ? t(`context.${translation}`) : label}
								</span>
								<span className="tabular-nums" title={`${formatNumber(tokens)} tokens`}>
									{formatTokens(tokens)}
								</span>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

function SessionContext({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const compact = useApp((s) => s.compact);
	const { snapshot, retry } = useContextBreakdown(session);
	const windowSize = session.contextUsage?.contextWindow ?? snapshot?.contextWindow ?? 0;
	const total = snapshot?.totalTokens ?? session.contextUsage?.tokens ?? 0;
	const used = windowSize ? (total / windowSize) * 100 : 0;
	const groups = new Map(snapshot?.categories.map((g) => [g.key, g]));
	const categories = keys
		.filter((k) => groups.has(k) || k === "skills" || k === "mcpTools")
		.sort((a, b) => (groups.get(b)?.tokens ?? -1) - (groups.get(a)?.tokens ?? -1));
	const auto = snapshot?.autocompact;
	const disabled = session.compacting || session.status === "running" || !session.items.length;
	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
			<div className="mx-auto max-w-md space-y-4">
				<div className="rounded-xl border border-border/75 bg-card p-4 shadow-2xs dark:bg-white/[0.02]">
					<h2 className="text-sm font-medium text-muted-foreground">{t("context.window")}</h2>
					<div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
						<span
							className={cn(
								"text-[length:calc(var(--ui-font-size)*2)] font-semibold tracking-tight tabular-nums",
								used >= 90 && "text-destructive",
							)}
						>
							{windowSize ? formatPercent(used, 1) : "—"}
						</span>
						<span className="text-xs tabular-nums text-muted-foreground" title={`${formatNumber(total)} tokens`}>
							{snapshot?.estimated ? t("context.approx", { tokens: formatTokens(total) }) : formatTokens(total)} /{" "}
							{windowSize ? formatTokens(windowSize) : "—"} tokens
						</span>
					</div>
					<div className="mt-3 flex h-2 overflow-hidden rounded-full bg-foreground/[0.08]" aria-hidden="true">
						{categories.map((key) => {
							const tokens = groups.get(key)?.tokens;
							return tokens ? (
								<span
									className={colors[key]}
									key={key}
									style={{ width: `${(100 * tokens) / Math.max(total, windowSize)}%` }}
									title={`${t(`context.${key}`)} · ${formatTokens(tokens)}`}
								/>
							) : null;
						})}
					</div>
					{windowSize > 0 && (
						<p className="mt-2.5 text-xs text-muted-foreground">
							{t("context.free", { tokens: `${formatTokens(Math.max(0, windowSize - total))} tokens` })}
						</p>
					)}
				</div>
				{!snapshot ? (
					<div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
						{snapshot === null ? (
							<>
								{t("context.unavailable")}
								<Button size="xs" variant="ghost" onClick={retry}>
									{t("context.retry")}
								</Button>
							</>
						) : (
							t("context.loading")
						)}
					</div>
				) : !snapshot.categories.length ? (
					<p className="px-1 text-sm text-muted-foreground">{t("context.empty")}</p>
				) : (
					<section className="space-y-2">
						<h3 className="px-1 text-xs font-medium text-muted-foreground">{t("context.composition")}</h3>
						<div className="rounded-xl border border-border/75 bg-card px-2 py-1.5 shadow-2xs dark:bg-white/[0.02]">
							{categories.map((k) => (
								<BreakdownRow key={k} name={k} group={groups.get(k)} />
							))}
						</div>
						<p className="px-1 text-xs leading-5 text-muted-foreground">{t("context.estimate")}</p>
					</section>
				)}
				{auto && (
					<section className="space-y-2.5 rounded-xl border border-border/75 bg-card p-4 shadow-2xs dark:bg-white/[0.02]">
						<div className="flex items-center justify-between gap-3 text-sm font-medium">
							{t("context.auto")}
							<span className="text-xs text-muted-foreground">
								{!auto.enabled
									? t("context.off")
									: auto.thresholdTokens > 0
										? `${formatTokens(auto.thresholdTokens)} tokens`
										: t("context.on")}
							</span>
						</div>
						{auto.enabled && auto.thresholdTokens > 0 && auto.remainingTokens !== null && (
							<p className="text-xs leading-5 text-muted-foreground">
								{auto.remainingTokens
									? t("context.ahead", { tokens: formatTokens(auto.remainingTokens) })
									: t("context.ready")}
							</p>
						)}
						{snapshot?.lastCompactionAt && (
							<p className="text-xs text-muted-foreground">
								{t("context.lastCompact")} · {relativeTime(snapshot.lastCompactionAt)}
							</p>
						)}
						{!session.readOnly && (
							<Button
								className="mt-2 w-full"
								variant="outline"
								size="sm"
								disabled={disabled}
								onClick={() => void compact()}
								title={session.status === "running" ? t("context.stopFirst") : t("context.compactDescription")}
							>
								{session.compacting ? <Loader2 className="animate-spin" /> : <Layers />}
								{session.compacting ? t("context.compacting") : t("context.compactNow")}
							</Button>
						)}
					</section>
				)}
			</div>
		</div>
	);
}

export function ContextPanel() {
	const session = useActiveSession();
	const { t } = useTranslation();
	return session ? (
		<SessionContext key={session.sessionId} session={session} />
	) : (
		<p className="p-5 text-sm text-muted-foreground">{t("context.empty")}</p>
	);
}
