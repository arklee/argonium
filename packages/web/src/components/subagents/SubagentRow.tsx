import type { SubagentItem } from "@argonium/gui-sdk";
import type { SubagentRecord, SubagentRunItem, SubagentStatus } from "@argonium/shared";
import {
	AlertCircle,
	ArrowDownRight,
	CheckCircle2,
	ChevronRight,
	Clock,
	Hand,
	Loader2,
	PauseCircle,
	Square,
	XCircle,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SteerDraft } from "@/components/SubagentSteer";
import { Button } from "@/components/ui/button";
import { agentColor, agentColorText } from "@/lib/agent-color";
import { formatDuration, formatTokens } from "@/lib/format";
import { isActiveSubagent, subagentElapsed } from "@/lib/subagents";
import { cn } from "@/lib/utils";

/** Presentation data only. The adapter resolves native transcripts and binds each action. */
export interface SubagentViewItem
	extends Omit<SubagentItem, "stop" | "steer" | "conversation">,
		Partial<
			Pick<
				SubagentRecord,
				| "external"
				| "mode"
				| "round"
				| "delivery"
				| "waitingApproval"
				| "agentColor"
				| "agentDisplayName"
				| "startedAt"
				| "endedAt"
				| "tokens"
				| "changedFiles"
			>
		> {
	legacy?: SubagentRunItem;
	stop?(): void;
	background?(): void;
	steer?(text: string): Promise<boolean>;
}

export interface SubagentList {
	records: readonly SubagentViewItem[];
	draft(id: string): SteerDraft;
	open(id?: string): void;
	stopAll?(): void;
	deliver?(): void;
	busy: boolean;
}

export function SubagentStatusIcon({
	status,
	waitingApproval,
	className,
}: {
	status: SubagentStatus;
	waitingApproval?: boolean;
	className?: string;
}) {
	const base = cn("size-3.5 shrink-0", className);
	if (waitingApproval && status === "running") return <Hand className={cn(base, "text-amber-500")} />;
	switch (status) {
		case "running":
			return <Loader2 className={cn(base, "animate-spin text-primary")} />;
		case "queued":
			return <Clock className={cn(base, "text-muted-foreground")} />;
		case "completed":
			return <CheckCircle2 className={cn(base, "text-emerald-500")} />;
		case "failed":
			return <XCircle className={cn(base, "text-destructive")} />;
		case "stopped":
			return <AlertCircle className={cn(base, "text-amber-500")} />;
		case "interrupted":
			return <PauseCircle className={cn(base, "text-muted-foreground")} />;
	}
}

/**
 * Type badge (colored when the definition sets `color`) and the handle, unless it repeats the type or the
 * description shown beside it, or the caller already shows it (`hideHandle`).
 */
export function SubagentLabel({
	record,
	className,
	hideHandle = false,
}: {
	record: SubagentViewItem;
	className?: string;
	hideHandle?: boolean;
}) {
	const bg = agentColor(record.agentColor);
	const label = record.agentDisplayName || record.agent;
	const handle = record.handle.toLowerCase();
	const showHandle =
		!hideHandle && handle !== record.agent.toLowerCase() && handle !== record.description.trim().toLowerCase();
	return (
		<span className={cn("flex min-w-0 shrink-0 items-center gap-1", className)}>
			<span
				className={cn("rounded px-1.5 py-0.5 font-mono text-[11px] font-medium", !bg && "bg-muted")}
				style={bg ? { backgroundColor: bg, color: agentColorText(bg) } : undefined}
				title={record.agentDisplayName ? record.agent : undefined}
			>
				{label}
			</span>
			{showHandle && <span className="truncate font-mono text-[11px] text-muted-foreground">@{record.handle}</span>}
		</span>
	);
}

/** Ticks once a second while `active`, so running durations stay current. */
export function useNow(active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [active]);
	return now;
}

/** One-line status text: approval wait, current activity, or the status label. */
export function useSubagentStatusText(): (record: SubagentViewItem) => string {
	const { t } = useTranslation();
	return (record) => {
		if (record.waitingApproval && record.status === "running") return t("tools.waitingApproval");
		if (record.status === "running" && record.activity) return record.activity;
		return t(`subagents.status.${record.status}`);
	};
}

/** Tokens · duration · files, as compact muted facts. */
export function SubagentFacts({ record, className }: { record: SubagentViewItem; className?: string }) {
	const { t } = useTranslation();
	const now = useNow(isActiveSubagent(record.status));
	const elapsed = subagentElapsed(record, now);
	const files = record.changedFiles?.length ?? 0;
	return (
		<span className={cn("flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground tabular-nums", className)}>
			{record.round && record.round > 1 && <span>{t("subagents.round", { round: record.round })}</span>}
			{record.tokens ? <span>{t("context.tokens", { tokens: formatTokens(record.tokens) })}</span> : null}
			{files > 0 && <span>{t("tools.subagent.filesChanged", { count: files })}</span>}
			{elapsed !== undefined && elapsed >= 1000 && <span>{formatDuration(elapsed)}</span>}
		</span>
	);
}

/** Clickable row: status, label, description / activity, facts, and optional actions. */
export function SubagentRow({
	record,
	onOpen,
	onStop,
	onBackground,
	trailing,
	className,
	selected = false,
	compact = false,
	showFacts = true,
}: {
	record: SubagentViewItem;
	onOpen?: () => void;
	onStop?: () => void;
	onBackground?: () => void;
	trailing?: ReactNode;
	className?: string;
	selected?: boolean;
	compact?: boolean;
	showFacts?: boolean;
}) {
	const { t } = useTranslation();
	const statusText = useSubagentStatusText();
	const active = isActiveSubagent(record.status);
	const foreground = record.mode === "foreground" && record.status === "running";
	const waiting = Boolean(record.waitingApproval && record.status === "running");
	const secondary = active ? statusText(record) : record.error || undefined;
	const clickable = Boolean(onOpen);
	const actions = (
		<>
			{foreground && onBackground && (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="size-6 shrink-0 text-muted-foreground opacity-70 hover:text-foreground group-hover/sub:opacity-100"
					title={t("subagents.toBackgroundHint")}
					aria-label={t("subagents.toBackground")}
					onClick={(e) => {
						e.stopPropagation();
						onBackground();
					}}
				>
					<ArrowDownRight className="size-3.5" />
				</Button>
			)}
			{active && onStop && (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="size-6 shrink-0 text-muted-foreground opacity-70 hover:text-destructive group-hover/sub:opacity-100"
					title={t("subagents.stopOne")}
					aria-label={t("subagents.stopOne")}
					onClick={(e) => {
						e.stopPropagation();
						onStop();
					}}
				>
					<Square className="size-2.5 fill-current" />
				</Button>
			)}
			{trailing}
		</>
	);

	if (compact) {
		return (
			<div
				className={cn(
					"group/sub flex min-w-0 items-start gap-2 rounded-md px-2.5 py-2 text-xs transition-colors",
					selected && "bg-muted",
					clickable && "hover:bg-muted/80",
					className,
				)}
			>
				<button
					type="button"
					disabled={!clickable}
					onClick={onOpen}
					title={clickable ? t("tools.subagent.openTranscript") : statusText(record)}
					className={cn(
						"flex min-w-0 flex-1 items-start gap-2 text-left",
						clickable ? "cursor-pointer" : "cursor-default opacity-80",
					)}
				>
					<span className="mt-0.5">
						<SubagentStatusIcon status={record.status} waitingApproval={record.waitingApproval} />
					</span>
					<div className="min-w-0 flex-1 space-y-0.5">
						<div className="flex items-center gap-1.5">
							<SubagentLabel record={record} />
							{record.delivery === "held" && (
								<span className="shrink-0 rounded bg-amber-500/15 px-1 py-px text-[10px] font-medium text-amber-600 dark:text-amber-400">
									{t("subagents.delivery.held")}
								</span>
							)}
							<span className="min-w-0 flex-1 truncate font-medium text-foreground">{record.description}</span>
						</div>
						<div className="flex items-center gap-2 text-[11px] text-muted-foreground">
							<span
								className={cn(
									"min-w-0 flex-1 truncate",
									record.status === "failed" && "text-destructive",
									waiting && "font-medium text-amber-600 dark:text-amber-400",
								)}
								title={secondary ?? statusText(record)}
							>
								{secondary ?? statusText(record)}
							</span>
							{showFacts && <SubagentFacts record={record} />}
						</div>
					</div>
				</button>
				<div className="flex shrink-0 items-center gap-0.5">
					{actions}
					{clickable && (
						<ChevronRight className="mt-1 size-3.5 shrink-0 text-muted-foreground opacity-60 group-hover/sub:opacity-100" />
					)}
				</div>
			</div>
		);
	}

	return (
		<div
			className={cn("group/sub flex min-w-0 items-center gap-2 px-3 py-2 text-xs", selected && "bg-muted", className)}
		>
			<button
				type="button"
				disabled={!clickable}
				onClick={onOpen}
				title={clickable ? t("tools.subagent.openTranscript") : statusText(record)}
				className={cn(
					"flex min-w-0 flex-1 items-center gap-2 text-left",
					clickable ? "cursor-pointer" : "cursor-default",
				)}
			>
				<SubagentStatusIcon status={record.status} waitingApproval={record.waitingApproval} />
				<SubagentLabel record={record} />
				<span className="min-w-0 flex-1 truncate">
					<span className="text-foreground/90">{record.description}</span>
					{secondary && (
						<span
							className={cn(
								"ml-2",
								record.status === "failed"
									? "text-destructive"
									: waiting
										? "font-medium text-amber-600 dark:text-amber-400"
										: "text-muted-foreground",
							)}
							title={secondary}
						>
							{secondary}
						</span>
					)}
				</span>
				{record.delivery === "held" && (
					<span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-px text-[10px] font-medium text-amber-600 dark:text-amber-400">
						{t("subagents.delivery.held")}
					</span>
				)}
				{showFacts && <SubagentFacts record={record} />}
				{clickable && (
					<ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-60 group-hover/sub:opacity-100" />
				)}
			</button>
			{actions}
		</div>
	);
}
