import type { SubagentRunItem } from "@argonium/shared";
import {
	AlertCircle,
	ArrowLeft,
	CheckCircle2,
	ChevronRight,
	Clock,
	Inbox,
	List,
	Loader2,
	Maximize2,
	Minimize2,
	Square,
	XCircle,
} from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { VList } from "virtua";
import { SubagentRunBadge } from "@/components/AgentBadge";
import { SubagentSteer } from "@/components/SubagentSteer";
import {
	SubagentFacts,
	SubagentLabel,
	type SubagentList,
	SubagentRow,
	SubagentStatusIcon,
	type SubagentViewItem,
} from "@/components/subagents/SubagentRow";
import { Button } from "@/components/ui/button";
import { formatTokens, thinkingLevelLabel } from "@/lib/format";
import { isActiveSubagent, sortActiveSubagents } from "@/lib/subagents";
import { cn } from "@/lib/utils";

function shortModelName(model: string): string {
	const slash = model.indexOf("/");
	return slash > 0 ? model.slice(slash + 1) : model;
}

function formatDuration(ms: number): string {
	if (ms < 1000) return `${ms}ms`;
	const sec = ms / 1000;
	if (sec < 60) return `${sec.toFixed(1)}s`;
	return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

function LegacyStatusIcon({ status, className }: { status: SubagentRunItem["status"]; className?: string }) {
	const base = cn("size-3.5 shrink-0", className);
	switch (status) {
		case "running":
			return <Loader2 className={cn(base, "animate-spin text-primary")} />;
		case "queued":
			return <Clock className={cn(base, "text-muted-foreground")} />;
		case "done":
			return <CheckCircle2 className={cn(base, "text-emerald-500")} />;
		case "failed":
			return <XCircle className={cn(base, "text-destructive")} />;
		case "aborted":
			return <AlertCircle className={cn(base, "text-amber-500")} />;
	}
}

function LegacyRunRow({ run, selected, onOpen }: { run: SubagentRunItem; selected: boolean; onOpen(): void }) {
	const { t } = useTranslation();
	const clickable = Boolean(run.sessionPath);
	const firstLine = (run.task.trim().split(/\r?\n/, 1)[0] ?? "").trim();
	const statusText = t(`tools.subagent.status.${run.status}`);

	const modelText = run.model
		? run.thinkingLevel && run.thinkingLevel !== "off"
			? `${shortModelName(run.model)} (${thinkingLevelLabel(run.thinkingLevel, t)})`
			: shortModelName(run.model)
		: run.thinkingLevel && run.thinkingLevel !== "off"
			? thinkingLevelLabel(run.thinkingLevel, t)
			: undefined;

	const metaParts: string[] = [];
	if (run.status !== "done") metaParts.push(statusText);
	if (modelText) metaParts.push(modelText);
	if (run.tokens) metaParts.push(t("context.tokens", { tokens: formatTokens(run.tokens) }));
	if (run.changedFileCount) metaParts.push(t("tools.subagent.filesChanged", { count: run.changedFileCount }));

	return (
		<button
			type="button"
			disabled={!clickable}
			title={clickable ? t("tools.subagent.openTranscript") : statusText}
			onClick={() => {
				if (run.sessionPath) onOpen();
			}}
			className={cn(
				"flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors",
				selected && "bg-muted",
				clickable ? "cursor-pointer hover:bg-muted/80" : "cursor-default opacity-80",
			)}
		>
			<span className="mt-0.5">
				<LegacyStatusIcon status={run.status} />
			</span>
			<div className="min-w-0 flex-1 space-y-1">
				<div className="flex items-center gap-1.5">
					<SubagentRunBadge run={run} />
					<span className="min-w-0 flex-1 truncate font-medium text-foreground">{firstLine || statusText}</span>
					{run.durationMs ? (
						<span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
							{formatDuration(run.durationMs)}
						</span>
					) : null}
					{clickable && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
				</div>
				{metaParts.length > 0 && (
					<div
						className="truncate text-[11px] text-muted-foreground"
						title={run.model ? `${run.model} · ${metaParts.join(" · ")}` : metaParts.join(" · ")}
					>
						{metaParts.join(" · ")}
					</div>
				)}
				{run.status === "failed" && run.error && (
					<div className="truncate text-[11px] text-destructive" title={run.error}>
						{run.error}
					</div>
				)}
			</div>
		</button>
	);
}

/** Keep both sections in one scroll viewport, including their headings in the first row. */
function SubagentRows({
	active,
	finished,
	children,
}: {
	active: SubagentViewItem[];
	finished: SubagentViewItem[];
	children: (entry: SubagentViewItem, running: boolean) => ReactNode;
}) {
	const { t } = useTranslation();
	return (
		<VList className="min-h-0 flex-1" data={{ length: active.length + finished.length }}>
			{(_, index) => {
				const running = index < active.length;
				const entry = running ? active[index]! : finished[index - active.length]!;
				const heading = active.length > 0 && (index === 0 || index === active.length);
				return (
					<div key={entry.id} className={cn("px-2 pb-0.5", index === 0 && "pt-2")}>
						{heading && (
							<div className={cn("px-2.5 pb-1 text-[11px] font-medium text-muted-foreground", !running && "pt-2.5")}>
								{t(running ? "tools.subagent.sectionRunning" : "tools.subagent.sectionFinished")}
							</div>
						)}
						{children(entry, running)}
					</div>
				);
			}}
		</VList>
	);
}

function ListView({
	list: { records, busy, open, stopAll, deliver },
	selectedId,
	active,
	finished,
}: {
	list: SubagentList;
	selectedId?: string;
	active: SubagentViewItem[];
	finished: SubagentViewItem[];
}) {
	const { t } = useTranslation();
	const heldCount = records.filter((r) => r.delivery === "held").length;
	if (!records.length)
		return (
			<div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
				{t("tools.subagent.empty")}
			</div>
		);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-[11px] text-muted-foreground">
				<span>
					{active.length > 0
						? t("tools.subagent.panelSummaryActive", { running: active.length, finished: finished.length })
						: t("tools.subagent.panelSummaryDone", { count: finished.length })}
				</span>
				{active.length > 0 && stopAll && (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-destructive"
						onClick={stopAll}
					>
						<Square className="mr-1 size-2 fill-current" />
						{t("subagents.dock.stopAll")}
					</Button>
				)}
			</div>
			{heldCount > 0 && (
				<div className="flex shrink-0 items-center gap-2 border-b bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground">
					<Inbox className="size-3.5 shrink-0" />
					<span className="min-w-0 flex-1 truncate">{t("subagents.dock.held", { count: heldCount })}</span>
					<Button
						type="button"
						variant="outline"
						size="xs"
						className="h-6 px-2 text-[11px]"
						disabled={busy || !deliver}
						onClick={deliver}
					>
						{t("subagents.dock.deliver")}
					</Button>
				</div>
			)}
			<SubagentRows active={active} finished={finished}>
				{(record) =>
					record.legacy ? (
						<LegacyRunRow run={record.legacy} selected={record.id === selectedId} onOpen={() => open(record.id)} />
					) : (
						<SubagentRow
							record={record}
							compact
							selected={record.id === selectedId}
							onOpen={() => open(record.id)}
							onStop={record.stop}
							onBackground={record.background}
						/>
					)
				}
			</SubagentRows>
		</div>
	);
}

interface SubagentTabItem {
	key: string;
	label: string;
	title: string;
	icon: ReactNode;
	selected: boolean;
	onSelect: () => void;
}

/** Detail mode header: back to the full list, then one tab per subagent (status icon + handle). */
function SubagentTabStrip({
	tabs,
	total,
	onShowList,
	className,
}: {
	tabs: SubagentTabItem[];
	total: number;
	onShowList: () => void;
	className?: string;
}) {
	const { t } = useTranslation();
	const selectedRef = useRef<HTMLButtonElement>(null);
	const selectedKey = tabs.find((tab) => tab.selected)?.key;
	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll only when the selection changes.
	useEffect(() => {
		selectedRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [selectedKey]);
	return (
		<div className={cn("flex h-9 shrink-0 items-center gap-1 border-b pr-1 pl-1.5", className)}>
			<Button
				type="button"
				variant="ghost"
				size="xs"
				className="h-6 shrink-0 gap-1 px-1.5 text-[11px] text-muted-foreground"
				title={t("tools.subagent.showList")}
				aria-label={t("tools.subagent.showList")}
				onClick={onShowList}
			>
				<List className="size-3.5" />
				<span className="tabular-nums">{total}</span>
			</Button>
			<div className="h-4 w-px shrink-0 bg-border" />
			<div
				role="tablist"
				aria-label={t("tools.subagent.panelTitle")}
				className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
			>
				{tabs.map((tab) => (
					<button
						key={tab.key}
						ref={tab.selected ? selectedRef : undefined}
						type="button"
						role="tab"
						aria-selected={tab.selected}
						title={tab.title || tab.label}
						onClick={tab.onSelect}
						className={cn(
							"flex h-6 max-w-40 shrink-0 items-center gap-1 rounded-md px-1.5 font-mono text-[11px] transition-colors",
							tab.selected
								? "bg-foreground/10 text-foreground"
								: "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
						)}
					>
						{tab.icon}
						<span className="truncate">{tab.label}</span>
					</button>
				))}
			</div>
		</div>
	);
}

/** The same list, siblings, details and controls for every source. Only the transcript is provided by the adapter. */
export function SubagentsPanel({
	list,
	selectedId,
	showList,
	expand,
	main,
	children,
}: {
	list: SubagentList;
	selectedId?: string;
	showList: boolean;
	expand(): void;
	main?: { back(): void; restore(): void };
	children: ReactNode;
}) {
	const { t } = useTranslation();
	const { records, open } = list;
	const active = sortActiveSubagents(records.filter((r) => isActiveSubagent(r.status)));
	const finished = records.filter((r) => !isActiveSubagent(r.status));
	const selected = records.find((r) => r.id === selectedId);
	if (showList || !selected) {
		return <ListView list={list} selectedId={selectedId} active={active} finished={finished.reverse()} />;
	}
	const tabs = [...active, ...finished].map((record) => ({
		key: record.id,
		label: record.handle,
		title: record.description,
		icon: <SubagentStatusIcon status={record.status} waitingApproval={record.waitingApproval} className="size-3" />,
		selected: selected.id === record.id,
		onSelect: () => open(record.id),
	}));
	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
			<SubagentTabStrip tabs={tabs} total={tabs.length} onShowList={() => open()} />
			<div className="flex h-9 shrink-0 items-center gap-1.5 border-b px-2.5">
				{main && (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						title={t("tools.subagent.back")}
						aria-label={t("tools.subagent.back")}
						onClick={main.back}
					>
						<ArrowLeft />
					</Button>
				)}
				{selected.legacy ? (
					<SubagentRunBadge run={selected.legacy} />
				) : (
					<SubagentLabel record={selected} hideHandle={!main} />
				)}
				<span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={selected.description}>
					{selected.description || t("common.untitledSession")}
				</span>
				{main ? (
					<SubagentFacts record={selected} />
				) : selected.round && selected.round > 1 ? (
					<span className="shrink-0 rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
						{t("subagents.round", { round: selected.round })}
					</span>
				) : null}
				{selected.background && (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						title={t("subagents.toBackgroundHint")}
						onClick={selected.background}
					>
						{t("subagents.toBackground")}
					</Button>
				)}
				{main ? (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						title={t("tools.subagent.restoreToPanel")}
						aria-label={t("tools.subagent.restoreToPanel")}
						onClick={main.restore}
					>
						<Minimize2 />
					</Button>
				) : (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						data-expand-main
						title={t("tools.subagent.expandToMain")}
						aria-label={t("tools.subagent.expandToMain")}
						onClick={expand}
					>
						<Maximize2 className="size-3.5" />
					</Button>
				)}
				{selected.stop && (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className="hover:text-destructive"
						title={t("subagents.stopOne")}
						aria-label={t("subagents.stopOne")}
						onClick={selected.stop}
					>
						<Square className="size-2.5 fill-current" />
					</Button>
				)}
			</div>
			{children ?? (
				<div className="min-h-0 flex-1 space-y-2 overflow-auto p-4 text-sm whitespace-pre-wrap wrap-anywhere">
					{selected.external && (
						<>
							<div className="text-xs font-medium text-muted-foreground">
								{selected.agentDisplayName} · {selected.external.transport.toUpperCase()} ·{" "}
								{t("subagents.externalTask")}
							</div>
							<div className="mb-4 rounded-lg bg-muted/60 p-3">{selected.external.task}</div>
						</>
					)}
					<div className="text-xs text-muted-foreground">
						{selected.activity || t(`subagents.status.${selected.status}`)}
					</div>
					{selected.error && <div className="text-destructive">{selected.error}</div>}
					<div>{selected.external ? selected.external.report : selected.resultPreview || selected.description}</div>
				</div>
			)}
			{selected.steer && (
				<div className="mx-auto w-full max-w-3xl shrink-0 border-t px-3 py-2">
					<SubagentSteer
						key={selected.id}
						draft={list.draft(selected.id)}
						compact={!main}
						running={isActiveSubagent(selected.status)}
						steer={selected.steer}
					/>
				</div>
			)}
		</div>
	);
}
