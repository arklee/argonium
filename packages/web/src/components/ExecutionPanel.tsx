import type { SessionState, SubagentRecord, ToolCallState } from "@argonium/shared";
import { ArrowUpRight, Check, ChevronRight, ListTree, MessageSquareText, Search, TriangleAlert, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DiffStat } from "@/components/DiffView";
import { SubagentStatusIcon } from "@/components/subagents/SubagentRow";
import { ThinkingBlock } from "@/components/ThinkingBlock";
import { callState, isPinnedCall, rowTarget, ToolCallCard } from "@/components/ToolCallCard";
import { CallIcon, useToolVerb } from "@/components/ToolSummary";
import { Button } from "@/components/ui/button";
import { formatDuration } from "@/lib/format";
import { isActiveSubagent, useSubagentLinks } from "@/lib/subagents";
import { projectSegments } from "@/lib/transcript/build";
import { executionEntries, failedCall, matchesCall } from "@/lib/transcript/execution";
import { TranscriptSessionContext } from "@/lib/transcript/session-context";
import { actionTitle } from "@/lib/transcript/tool-title";
import type { CallRef } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { useActiveSession } from "@/stores/app";
import { useExecutionTarget } from "@/stores/execution";
import { useTreeView } from "@/stores/tree-view";

interface OperationProps {
	call: CallRef;
	tool?: ToolCallState;
	agent?: SubagentRecord;
	cwd: string;
	script: boolean;
	approval: boolean;
	selected: boolean;
	onSelect: () => void;
	request?: { reveal: boolean };
	locate: () => void;
}

function Operation({ call, tool, agent, cwd, script, approval, selected, request, onSelect, locate }: OperationProps) {
	const { t } = useTranslation();
	const verb = useToolVerb();
	const [open, setExpanded] = useState(false);
	const failed = failedCall(tool, agent);
	const state = failed ? "error" : agent && isActiveSubagent(agent.status) ? "running" : callState(tool, approval);
	const active = state === "running" || state === "pending";
	const d = call.display;
	const target = rowTarget(d, agent?.description ?? (d.kind === "agent" ? d.description : d.summary) ?? "", t);
	const detail = target.full || target.text;
	const ms = tool?.process?.durationMs ?? tool?.durationMs;
	const purpose = actionTitle(d, call.args, call.name, t, approval);
	const title = script
		? t("tools.scriptResult")
		: d.kind === "shell"
			? purpose && !d.command.startsWith(purpose)
				? purpose
				: t("execution.command")
			: failed
				? d.title || call.name
				: verb(d, call.name, active, call.source);
	useLayoutEffect(() => {
		if (request?.reveal) setExpanded(true);
	}, [request]);
	return (
		<div data-execution-call={call.toolCallId} data-selected={selected || undefined} className="relative min-w-0 pb-1">
			<div
				className={cn("flex items-center rounded-lg pr-1 hover:bg-muted/70", (selected || open) && "bg-primary/[0.08]")}
			>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => {
						onSelect();
						setExpanded(!open);
					}}
					className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-2 text-left text-[13px]"
				>
					<span className="grid size-6 shrink-0 place-items-center rounded-md border bg-background">
						<CallIcon state={state} name={call.name} display={d} source={call.source} />
					</span>
					<span className="min-w-0 flex-1">
						<span className="flex items-center gap-2">
							<span className="truncate">{title}</span>
							{!!tool?.diffs?.length && <DiffStat diffs={tool.diffs} />}
							<span
								className={cn(
									"ml-auto flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground",
									failed && "text-destructive",
									approval && "text-amber-600 dark:text-amber-400",
								)}
							>
								{failed ? (
									<>
										{ms !== undefined && formatDuration(ms)} {t("tools.commandFailed")}
									</>
								) : approval ? (
									t("tools.waitingApproval")
								) : active ? (
									t("chat.working")
								) : tool?.process?.status === "stopped" || agent?.status === "stopped" ? (
									t("tools.processStopped")
								) : (
									<>
										{ms !== undefined && formatDuration(ms)}
										<Check
											className="size-3.5 text-emerald-600 dark:text-emerald-400"
											aria-label={t("tools.completed")}
										/>
									</>
								)}
							</span>
						</span>
						{detail && !(open && d.kind === "shell") && (
							<span
								className={cn("mt-0.5 block truncate text-xs text-muted-foreground", target.mono && "font-mono")}
								title={detail}
							>
								{detail}
							</span>
						)}
					</span>
					<ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")} />
				</button>
			</div>
			{open && (
				<div className="ml-9 min-w-0">
					<ToolCallCard evidenceOnly call={call} tool={tool} cwd={cwd} awaitingApproval={approval} />
					<div className="mb-2 flex flex-wrap items-center justify-end gap-1">
						{agent && <AgentLink agent={agent} />}
						<Button size="xs" variant="ghost" className="text-muted-foreground" onClick={locate}>
							<MessageSquareText />
							{t("execution.locate")}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}

function AgentLink({ agent, mention }: { agent: SubagentRecord; mention?: boolean }) {
	const links = useSubagentLinks();
	const { t } = useTranslation();
	if (mention)
		return (
			<button
				type="button"
				disabled={!links}
				onClick={() => links?.open(agent.id)}
				className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] enabled:hover:bg-muted"
			>
				<SubagentStatusIcon status={agent.status} waitingApproval={agent.waitingApproval} />
				<span className="min-w-0 flex-1 truncate">
					@{agent.handle} · {agent.description}
				</span>
				<span className="text-xs text-muted-foreground">{t(`subagents.status.${agent.status}`)}</span>
				{links && <ArrowUpRight className="size-3.5" />}
			</button>
		);
	return links ? (
		<Button variant="ghost" size="xs" onClick={() => links.open(agent.id)}>
			<ArrowUpRight />
			{t("tools.subagent.openTranscript")}
		</Button>
	) : null;
}

function ActivityLog({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const { sessionId, items, tools, status, subagents } = session;
	const [query, setQuery] = useState("");
	const [onlyFailed, setOnlyFailed] = useState(false);
	const [choices, setChoices] = useState<Record<string, boolean>>({});
	const [target, setTarget] = useState<{ callId: string; reveal: boolean }>();
	const pending = useExecutionTarget((s) => (s.pending?.sessionId === sessionId ? s.pending : undefined));
	const container = useRef<HTMLDivElement>(null);
	const previous = useRef<ReturnType<typeof projectSegments>>(undefined);
	const projection = useMemo(
		() => projectSegments(items, tools, { running: status === "running", isPinned: isPinnedCall }, previous.current),
		[items, tools, status],
	);
	useLayoutEffect(() => {
		previous.current = projection;
	}, [projection]);
	const approvals = new Set(
		session.pendingInteractions.flatMap((i) => (i.kind === "tool_approval" ? [i.toolCallId] : [])),
	);
	const agents = new Map(subagents?.flatMap((a) => (a.toolCallId ? [[a.toolCallId, a] as const] : [])));
	const search = query.toLowerCase().trim();
	let failures = 0;
	const filtering = onlyFailed || !!search;
	// A direct @mention has no parent Agent tool call. Only include records referenced by this branch.
	const mentioned = new Set<string>();
	for (const item of items)
		if (item.kind === "notice" && item.subagent?.event === "started") {
			for (const id of item.subagent.subagentIds) mentioned.add(id);
		}
	const mentions =
		subagents?.filter(
			(agent) =>
				agent.origin === "mention" &&
				mentioned.has(agent.id) &&
				(!search || [agent.handle, agent.description].some((text) => text.toLowerCase().includes(search))),
		) ?? [];
	const failedMentions = mentions.filter((agent) => failedCall(undefined, agent));
	failures += failedMentions.length;
	const visibleMentions = onlyFailed ? failedMentions : mentions;
	const turns = projection.segments
		.flatMap((segment) => {
			if (segment.type !== "turn") return [];
			const { turn } = segment;
			const all = executionEntries(turn);
			const matches = search
				? all.filter(({ step }) => step.type !== "thought" && matchesCall(step.call, search))
				: all;
			const errors = matches.filter(
				({ step }) =>
					step.type !== "thought" && failedCall(tools[step.call.toolCallId], agents.get(step.call.toolCallId)),
			);
			failures += errors.length;
			const entries = onlyFailed ? errors : matches;
			return entries.some(({ step }) => step.type !== "thought") ? [{ turn, entries }] : [];
		})
		.reverse();
	useLayoutEffect(() => {
		if (!pending) return;
		const match = turnForCall(projection.segments, pending.callId);
		setOnlyFailed(false);
		setQuery("");
		if (match) setChoices((s) => ({ ...s, [match]: true }));
		setTarget(pending);
		useExecutionTarget.setState({ pending: undefined });
	}, [pending, projection]);
	useLayoutEffect(() => {
		if (!target) return;
		container.current?.querySelector("[data-selected]")?.scrollIntoView({ block: "nearest" });
	}, [target]);
	function filter(text: string, failed: boolean) {
		setQuery(text);
		setOnlyFailed(failed);
		setTarget(undefined);
		setChoices({});
	}
	return (
		<TranscriptSessionContext.Provider value={sessionId}>
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex items-center gap-2 border-b px-3 py-3">
					<label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-muted/30 px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
						<Search className="size-3.5 shrink-0" />
						<input
							aria-label={t("execution.search")}
							placeholder={t("execution.search")}
							value={query}
							onChange={(e) => filter(e.target.value, onlyFailed)}
							className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
						/>
						{query && (
							<button type="button" aria-label={t("execution.clear")} onClick={() => filter("", onlyFailed)}>
								<X className="size-3.5" />
							</button>
						)}
					</label>
					<Button
						size="sm"
						variant={onlyFailed ? "secondary" : "ghost"}
						aria-pressed={onlyFailed}
						className={cn(
							"h-8 px-2 text-xs",
							onlyFailed ? "bg-destructive/10 text-destructive" : "text-muted-foreground",
						)}
						onClick={() => filter(query, !onlyFailed)}
					>
						<TriangleAlert />
						{t("execution.failedOnly")}
						{failures > 0 && <span className="tabular-nums">{failures}</span>}
					</Button>
				</div>
				<div ref={container} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-5">
					{visibleMentions.length > 0 && (
						<section className="border-b px-2 py-2">
							{visibleMentions.map((agent) => (
								<AgentLink key={agent.id} agent={agent} mention />
							))}
						</section>
					)}
					{!turns.length && !visibleMentions.length && (
						<div className="flex flex-col items-center gap-2 px-4 pt-16 text-center text-[13px] text-muted-foreground">
							<ListTree className="size-6" />
							<p className="font-medium text-foreground">
								{filtering ? t("execution.noResults") : t("execution.empty")}
							</p>
							{filtering ? (
								<Button size="sm" variant="outline" onClick={() => filter("", false)}>
									{t("execution.reset")}
								</Button>
							) : (
								<p>{t("execution.hint")}</p>
							)}
						</div>
					)}
					{turns.map(({ turn, entries }, i) => {
						const open = choices[turn.id] ?? (filtering || i === 0);
						const name = turn.user?.text.trim() || t("execution.untitled");
						const count = entries.filter(({ step }) => step.type === "call").length;
						return (
							<section key={turn.id} className="border-b py-1.5 last:border-b-0">
								<div className="flex items-center">
									<button
										type="button"
										aria-expanded={open}
										onClick={() => setChoices((s) => ({ ...s, [turn.id]: !open }))}
										className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-2.5 text-left text-[13px] hover:bg-muted/60"
									>
										<ChevronRight className={cn("size-4 shrink-0 text-muted-foreground", open && "rotate-90")} />
										<span className="min-w-0 flex-1 truncate font-medium" title={name}>
											{name}
										</span>
										{count > 0 && (
											<span className="shrink-0 text-xs tabular-nums text-muted-foreground">
												{t("tools.calls", { count })}
											</span>
										)}
										{turn.status === "running" ? (
											<span className="size-2 rounded-full bg-primary motion-safe:animate-pulse" />
										) : (
											turn.workMs !== undefined && (
												<span className="shrink-0 text-xs tabular-nums text-muted-foreground">
													· {formatDuration(turn.workMs)}
												</span>
											)
										)}
									</button>
									<Button
										variant="ghost"
										size="icon-xs"
										className="text-muted-foreground"
										title={t("execution.locate")}
										aria-label={t("execution.locate")}
										onClick={() =>
											useTreeView.getState().requestScrollChat(sessionId, [turn.user?.id ?? entries[0]!.rowKey])
										}
									>
										<MessageSquareText />
									</Button>
								</div>
								{open && (
									<div className="relative ml-2.5 before:absolute before:inset-y-6 before:left-[19px] before:border-l before:border-border/70">
										{entries.map(({ step, rowKey }) => {
											if (step.type === "thought")
												return (
													<div key={step.key} className="relative bg-background pl-3">
														<ThinkingBlock id={`execution-${step.key}`} text={step.text} streaming={step.streaming} />
													</div>
												);
											const { call } = step;
											const id = call.toolCallId;
											return (
												<Operation
													key={step.key}
													call={call}
													tool={tools[id]}
													cwd={session.cwd}
													agent={agents.get(id)}
													script={step.type === "script"}
													approval={approvals.has(id)}
													selected={id === target?.callId}
													onSelect={() => setTarget(undefined)}
													request={id === target?.callId ? target : undefined}
													locate={() => useTreeView.getState().requestScrollChat(sessionId, [rowKey])}
												/>
											);
										})}
									</div>
								)}
							</section>
						);
					})}
				</div>
			</div>
		</TranscriptSessionContext.Provider>
	);
}

function turnForCall(segments: ReturnType<typeof projectSegments>["segments"], callId: string) {
	for (const segment of segments)
		if (
			segment.type === "turn" &&
			executionEntries(segment.turn).some(({ step }) => step.type !== "thought" && step.call.toolCallId === callId)
		)
			return segment.turn.id;
}

export function ExecutionPanel() {
	const session = useActiveSession();
	return session ? <ActivityLog key={session.sessionId} session={session} /> : null;
}
