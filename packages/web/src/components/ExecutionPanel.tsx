import type { SessionState, SubagentRecord, ToolCallState } from "@argonium/shared";
import {
	ArrowUpRight,
	ChevronRight,
	CornerDownRight,
	ListTree,
	MessageSquareText,
	Search,
	TriangleAlert,
	X,
} from "lucide-react";
import { type MouseEventHandler, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ExecutionDetails, requestDuration } from "@/components/ExecutionDetails";
import { SubagentStatusIcon } from "@/components/subagents/SubagentRow";
import { callState, isPinnedCall, rowTarget } from "@/components/ToolCallCard";
import { CallIcon } from "@/components/ToolSummary";
import { Button } from "@/components/ui/button";
import { formatDuration } from "@/lib/format";
import { isActiveSubagent, useSubagentLinks } from "@/lib/subagents";
import { projectSegments } from "@/lib/transcript/build";
import { type ExecutionCall, executionRequests, failedCall, filterRequests } from "@/lib/transcript/execution";
import { TranscriptSessionContext } from "@/lib/transcript/session-context";
import { cn } from "@/lib/utils";
import { loadHistory, useActiveSession } from "@/stores/app";
import { useTreeView } from "@/stores/tree-view";

interface OperationProps extends ExecutionCall {
	tool?: ToolCallState;
	agent?: SubagentRecord;
	approval: boolean;
	live: boolean;
	onOpen: MouseEventHandler<HTMLButtonElement>;
}

function Operation({ call, tool, agent, parentName, approval, live, onOpen }: OperationProps) {
	const { t } = useTranslation();
	const failed = failedCall(tool, agent);
	const state = agent && isActiveSubagent(agent.status) ? "running" : callState(tool, approval);
	const d = call.display;
	const target = rowTarget(d, agent?.description ?? (d.kind === "agent" ? d.description : d.summary) ?? "", t);
	const detail = target.full || target.text;
	const ms = tool?.process?.durationMs ?? tool?.durationMs;
	let status: string;
	if (state === "blocked") status = t("execution.blocked");
	else if (failed) status = t("tree.toolCall.failed");
	else if (approval) status = t("tools.waitingApproval");
	else if (state === "pending" && !live) status = t("tree.toolCall.noResult");
	else if (state === "running" || state === "pending") status = t("chat.working");
	else if (tool?.process?.status === "stopped" || agent?.status === "stopped") status = t("tools.processStopped");
	else status = ms !== undefined ? formatDuration(ms) : t("tools.completed");
	return (
		<button
			type="button"
			data-execution-call={call.toolCallId}
			onClick={onOpen}
			className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2.5 text-left text-sm hover:bg-muted/70"
		>
			{parentName && (
				<CornerDownRight
					className="size-3.5 shrink-0 text-muted-foreground"
					aria-label={t("tools.via", { name: parentName })}
				/>
			)}
			<CallIcon
				state={failed && state !== "blocked" ? "error" : state}
				name={call.name}
				display={d}
				source={call.source}
			/>
			<span className="min-w-0 flex-1">
				<span className="flex items-center gap-2">
					<span className="truncate font-mono" title={call.name}>
						{call.name || d.title}
					</span>
					<span
						className={cn("ml-auto shrink-0 text-xs tabular-nums text-muted-foreground", failed && "text-destructive")}
					>
						{status}
					</span>
				</span>
				{detail && (
					<span
						className={cn("mt-1 block truncate text-xs text-muted-foreground", target.mono && "font-mono")}
						title={detail}
					>
						{detail}
					</span>
				)}
			</span>
			<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
		</button>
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
				className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm enabled:hover:bg-muted"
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
	const [loading, setLoading] = useState(false);
	const [onlyFailed, setOnlyFailed] = useState(false);
	const [choices, setChoices] = useState<Record<string, boolean>>({});
	const [selection, select] = useState<{ requestId: string; callId?: string }>();
	const list = useRef<HTMLDivElement>(null);
	const bookmark = useRef<{ button: HTMLButtonElement; top: number }>(undefined);
	function inspect(button: HTMLButtonElement, requestId: string, callId?: string) {
		bookmark.current = { button, top: list.current?.scrollTop ?? 0 };
		select({ requestId, callId });
	}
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
			const trace = filterRequests(executionRequests(turn, tools), tools, agents, search, onlyFailed);
			failures += trace.failures;
			return trace.requests.length ? [{ turn, ...trace }] : [];
		})
		.reverse();
	// Resolve IDs on every update so a detail page follows streaming output without taking a snapshot.
	const request =
		selection && turns.flatMap(({ requests }) => requests).find(({ item }) => item.id === selection.requestId);
	const operation = request?.calls.find(({ call }) => call.toolCallId === selection?.callId);
	const detail = request && (!selection?.callId || operation) ? request : undefined;
	const agent = operation && agents.get(operation.call.toolCallId);
	useLayoutEffect(() => {
		if (detail) return;
		if (selection) select(undefined);
		if (bookmark.current && list.current) {
			list.current.scrollTop = bookmark.current.top;
			bookmark.current.button.focus({ preventScroll: true });
			bookmark.current = undefined;
		}
	}, [selection, detail]);
	function filter(text: string, failed: boolean) {
		setQuery(text);
		setOnlyFailed(failed);
		setChoices({});
	}
	return (
		<TranscriptSessionContext.Provider value={sessionId}>
			<div className={cn("flex min-h-0 flex-1 flex-col", detail && "hidden")}>
				<div className="flex items-center gap-2 border-b px-3 py-3">
					<label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-muted/30 px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
						<Search className="size-3.5 shrink-0" />
						<input
							aria-label={t("execution.search")}
							placeholder={t("execution.search")}
							value={query}
							onChange={(e) => filter(e.target.value, onlyFailed)}
							className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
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
				<div ref={list} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-5">
					{session.history && (
						<Button
							variant="ghost"
							size="sm"
							className="w-full"
							disabled={loading}
							onClick={() => {
								setLoading(true);
								void loadHistory(sessionId, filtering)
									.catch(() => toast.error(t("review.turnUnavailable")))
									.finally(() => setLoading(false));
							}}
						>
							{loading ? t("common.loading") : t("common.earlierHistory")}
						</Button>
					)}
					{visibleMentions.length > 0 && (
						<section className="border-b px-2 py-2">
							{visibleMentions.map((agent) => (
								<AgentLink key={agent.id} agent={agent} mention />
							))}
						</section>
					)}
					{!turns.length && !visibleMentions.length && (
						<div className="flex flex-col items-center gap-2 px-4 pt-16 text-center text-sm text-muted-foreground">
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
					{turns.map(({ turn, requests, direct, nested, failures }, i) => {
						const open = choices[turn.id] ?? (filtering || i === 0);
						const name = turn.user?.text.trim() || t("execution.untitled");
						const summary = [
							t("execution.requests", { count: requests.length }),
							direct > 0 && t("execution.direct", { count: direct }),
							nested > 0 && t("execution.nested", { count: nested }),
						]
							.filter(Boolean)
							.join(" · ");
						return (
							<section key={turn.id} className="border-b py-1.5 last:border-b-0">
								<div className="flex items-center">
									<button
										type="button"
										aria-expanded={open}
										onClick={() => setChoices((s) => ({ ...s, [turn.id]: !open }))}
										className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-2.5 text-left text-sm hover:bg-muted/60"
									>
										<ChevronRight className={cn("size-4 shrink-0 text-muted-foreground", open && "rotate-90")} />
										<span className="min-w-0 flex-1">
											<span className="block truncate font-medium" title={name}>
												{name}
											</span>
											<span className="mt-1 block text-xs tabular-nums text-muted-foreground">{summary}</span>
										</span>
										{failures > 0 && (
											<TriangleAlert
												className="size-3.5 shrink-0 text-destructive"
												aria-label={t("tools.failures", { count: failures })}
											/>
										)}
										{turn.status === "running" ? (
											<span className="size-1.5 rounded-full bg-primary" />
										) : (
											turn.workMs !== undefined && (
												<span className="shrink-0 text-xs tabular-nums text-muted-foreground">
													{formatDuration(turn.workMs)}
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
										onClick={() => useTreeView.getState().requestScrollChat(sessionId, [turn.user?.id ?? turn.id])}
									>
										<MessageSquareText />
									</Button>
								</div>
								{open &&
									requests.map(({ item, number, calls }) => {
										const ms = requestDuration(item);
										return (
											<div key={item.id} className="mb-2 ml-1.5">
												<button
													type="button"
													onClick={(e) => inspect(e.currentTarget, item.id)}
													className="flex w-full items-center gap-2 rounded-lg bg-muted/45 px-2 py-2 text-left text-xs text-muted-foreground hover:bg-muted"
												>
													<span className="shrink-0 font-medium text-foreground">
														{t("execution.request", { number: String(number) })}
													</span>
													<span className="min-w-0 flex-1 truncate">{item.model}</span>
													{item.errorMessage || item.stopReason === "error" ? (
														<TriangleAlert
															className="size-3.5 shrink-0 text-destructive"
															aria-label={t("tree.toolCall.failed")}
														/>
													) : item.streaming ? (
														<span className="shrink-0">{t("chat.working")}</span>
													) : (
														ms !== undefined && <span className="shrink-0 tabular-nums">{formatDuration(ms)}</span>
													)}
													<ChevronRight className="size-3.5 shrink-0" />
												</button>
												<div className="ml-3 border-l pl-2">
													{calls.map((entry) => {
														const id = entry.call.toolCallId;
														return (
															<Operation
																key={id}
																{...entry}
																tool={tools[id]}
																agent={agents.get(id)}
																approval={approvals.has(id)}
																live={turn.status === "running"}
																onOpen={(e) => inspect(e.currentTarget, item.id, id)}
															/>
														);
													})}
												</div>
											</div>
										);
									})}
							</section>
						);
					})}
				</div>
			</div>
			{detail && (
				<ExecutionDetails
					request={detail}
					operation={operation}
					tool={operation && tools[operation.call.toolCallId]}
					cwd={session.cwd}
					approval={!!operation && approvals.has(operation.call.toolCallId)}
					onBack={() => select(undefined)}
					locate={() => useTreeView.getState().requestScrollChat(sessionId, [operation?.rowKey ?? detail.item.id])}
				>
					{agent && <AgentLink agent={agent} />}
				</ExecutionDetails>
			)}
		</TranscriptSessionContext.Provider>
	);
}

export function ExecutionPanel() {
	const session = useActiveSession();
	return session ? <ActivityLog key={session.sessionId} session={session} /> : null;
}
