import {
	type BranchPoint,
	type SessionState,
	sessionUserCount,
	type TodoSnapshot,
	type TranscriptItem,
} from "@argonium/shared";
import { ArrowDown, CircleAlert, Compass, MessageCircleQuestion } from "lucide-react";
import { type HTMLAttributes, memo, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Virtualizer } from "virtua";
import { SessionContent } from "@/components/conversation/SessionContent";
import { TurnRail } from "@/components/conversation/TurnRail";
import { useReading } from "@/components/conversation/useReading";
import { Markdown } from "@/components/Markdown";
import { RenderBoundary } from "@/components/RenderBoundary";
import { SubagentNoticeLine } from "@/components/subagents/SubagentNotice";
import { isPinnedCall, ToolCallCard } from "@/components/ToolCallCard";
import { InteractionSummary } from "@/components/transcript/InteractionSummary";
import { Notice } from "@/components/transcript/Notice";
import { ProcessGroup, sameTools } from "@/components/transcript/ProcessGroup";
import { StatusLine } from "@/components/transcript/StatusLine";
import { type ProcessRailPosition, processRailPosition, rowGap } from "@/components/transcript/spacing";
import { TaskHistory } from "@/components/transcript/TaskHistory";
import { TurnFooter } from "@/components/transcript/TurnFooter";
import { TurnSummary } from "@/components/transcript/TurnSummary";
import { UserMessage } from "@/components/transcript/UserMessage";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { reducedMotion } from "@/lib/smooth-text";
import { useLinger } from "@/lib/steady";
import { type TranscriptActions, transcriptActions } from "@/lib/transcript/actions";
import { projectSegments, turnCalls, turnDiffFor } from "@/lib/transcript/build";
import { readingPosition } from "@/lib/transcript/cache";
import { useSummaryChoices } from "@/lib/transcript/disclosure";
import { transcriptPage } from "@/lib/transcript/page";
import { isAppendedRow, liveStatus, projectRows } from "@/lib/transcript/rows";
import { TranscriptSessionContext } from "@/lib/transcript/session-context";
import type { CallRef, Row, Tools, Turn } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import { loadHistory, useApp } from "@/stores/app";
import { childToolsOf } from "@/tools/registry";

const emptyTools: Tools = {};

const PinnedRow = memo(
	function PinnedRow({
		call,
		tools,
		pending,
		waiting,
	}: {
		call: CallRef;
		tools: Tools;
		pending: ReadonlySet<string>;
		waiting?: "ask" | "plan_approval";
	}) {
		const { t } = useTranslation();
		const result = tools[call.toolCallId]?.interactionResult;
		if (result) return <InteractionSummary result={result} />;
		if (waiting) {
			const Icon = waiting === "ask" ? MessageCircleQuestion : Compass;
			return (
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<Icon className="size-4 text-primary" />
					{t(waiting === "ask" ? "ask.title" : "planMode.waiting")}
				</div>
			);
		}
		return (
			<ToolCallCard call={call} tool={tools[call.toolCallId]} pinned awaitingApproval={pending.has(call.toolCallId)} />
		);
	},
	(prev, next) =>
		prev.pending === next.pending &&
		prev.waiting === next.waiting &&
		prev.call.completion === next.call.completion &&
		prev.call.args === next.call.args &&
		prev.call.argsText === next.call.argsText &&
		sameTools(prev.tools, next.tools),
);

const ItemRow = memo(function ItemRow({
	row,
	idle,
	branch,
	cwd,
	actions,
}: {
	row: Extract<Row, { kind: "user" | "notice" }>;
	idle: boolean;
	branch?: BranchPoint;
	cwd?: string;
	actions?: TranscriptActions;
}) {
	if (row.kind === "user")
		return <UserMessage item={row.item} canEdit={idle} branch={branch} cwd={cwd} actions={actions} />;
	return <Notice item={row.item} />;
});

interface Projection {
	segments: ReturnType<typeof projectSegments>;
	rows: ReturnType<typeof projectRows>;
}

function TranscriptRow({
	row,
	appended,
	rail,
	render,
	...props
}: HTMLAttributes<HTMLDivElement> & {
	row: Row;
	appended: boolean;
	rail?: ProcessRailPosition;
	render: (row: Row, fresh: boolean) => ReactNode;
}) {
	const { t } = useTranslation();
	// Latch once per keyed mount: token updates must neither restart nor cut short the entrance.
	const [fresh] = useState(() => appended && !reducedMotion());
	const content = render(row, fresh);
	return (
		<div {...props} data-arriving={fresh || undefined}>
			<RenderBoundary
				fallback={() => (
					<div className="flex items-center gap-1.5 text-sm text-muted-foreground">
						<CircleAlert className="size-3.5" />
						{t("chat.renderFailed")}
					</div>
				)}
			>
				{rail ? (
					<div className="process-rail" data-rail={rail}>
						{content}
					</div>
				) : (
					content
				)}
			</RenderBoundary>
		</div>
	);
}

interface Conversation {
	items: readonly TranscriptItem[];
	running: boolean;
	compact?: boolean;
}

/** No affinity to an Argon session. The key only determines the lifetime of this virtual list. */
export function ReadonlyTranscript({ id, items, running, compact }: Conversation & { id: string }) {
	return <TranscriptView key={id} items={items} running={running} compact={compact} />;
}

export function Transcript({ session, compact }: { session: SessionState; compact?: boolean }) {
	const connection = useApp((s) => s.connection);
	const active = useApp(
		(s) =>
			s.activeSessionId === session.sessionId &&
			!s.syncingSessions[session.sessionId] &&
			!s.unloadedSessions[session.sessionId],
	);
	const actions = useMemo(
		() => (active && !session.readOnly ? transcriptActions(session.sessionId, connection) : undefined),
		[active, session.readOnly, session.sessionId, connection],
	);
	// The prompt just sent, until its real message arrives (it ends the previous turn at once, too).
	const sending = useApp((s) => (s.sendingPrompt?.sessionId === session.sessionId ? s.sendingPrompt : undefined));
	const sendingItem = useMemo((): Extract<TranscriptItem, { kind: "user" }> | undefined => {
		if (!sending) return undefined;
		const users = sessionUserCount(session);
		if (users !== sending.userCount) return undefined;
		return { kind: "user", id: "sending", text: sending.text, imageCount: 0, timestamp: Date.now() };
	}, [sending, session]);
	return (
		<TranscriptView
			key={session.sessionId}
			items={session.items}
			running={session.status === "running"}
			compact={compact}
			session={session}
			sendingItem={sendingItem}
			actions={actions}
		/>
	);
}

interface ViewProps extends Conversation {
	session?: Pick<
		SessionState,
		| "sessionId"
		| "extensionStates"
		| "history"
		| "cwd"
		| "tools"
		| "userBranches"
		| "pendingInteractions"
		| "retry"
		| "compacting"
		| "workingMessage"
		| "turnDiffs"
	>;
	sendingItem?: Extract<TranscriptItem, { kind: "user" }>;
	actions?: TranscriptActions;
}

/** Both sources use the same grouping, streaming, virtualization and scroll anchoring. */
function TranscriptView({ items, running: active, compact, session, sendingItem, actions }: ViewProps) {
	const { t } = useTranslation();
	const sessionId = session?.sessionId;
	const sessionTools = session?.tools ?? emptyTools;
	const progress = useSlot("transcript.progress", "session", sessionId);
	const todo = session?.extensionStates?.["builtin:todo"] as (TodoSnapshot & { callId?: string }) | undefined;
	const compacting = session?.compacting ?? false;
	// Anchor the window once, not to the moving tail: appends must never evict a visible turn.
	const initialPage = () =>
		session?.history || (!compact && sessionId && readingPosition(sessionId))
			? transcriptPage(items, 0)
			: transcriptPage(items);
	const [boundary, setPage] = useState(() => (items.length ? initialPage() : undefined));
	const page = boundary ?? initialPage();
	const { start } = page;
	if (boundary === undefined && items.length) setPage(page);
	// An edit or replacement can truncate the history or invalidate the boundary.
	if (start && items[start]?.kind !== "user") setPage(transcriptPage(items, 0));
	const visible = useMemo(() => (start ? items.slice(start) : items), [items, start]);
	const omitted = page.omitted + (session?.history?.remaining ?? 0);
	const reveal = start
		? (all: boolean) => {
				setPage(transcriptPage(items, all ? 0 : start));
				return undefined;
			}
		: session?.history && sessionId
			? () => loadHistory(sessionId)
			: undefined;
	const branches = useMemo(() => {
		const points = new Map<string, BranchPoint>();
		if (session?.userBranches?.length) {
			let ordinal = session.history?.remaining ?? 0;
			for (const item of items) {
				if (item.kind !== "user") continue;
				const point = session.userBranches[ordinal++];
				if (point) points.set(item.id, point);
			}
		}
		return points;
	}, [items, session?.userBranches, session?.history]);
	const sendingNow = sendingItem !== undefined;
	const pendingApprovals = useMemo(
		() => new Set(session?.pendingInteractions.flatMap((i) => (i.kind === "tool_approval" ? [i.toolCallId] : []))),
		[session?.pendingInteractions],
	);
	const waiting = !!session?.pendingInteractions.length;
	// Manual compaction runs while idle, so it gets the status line too.
	const idle = !active && !compacting;
	// For drawing only: a run that ends and is continued right away (an extension resuming it) stays one run
	// on screen, and a real end swaps the status line for the footer in one step. Actions use `idle`.
	const running = useLinger(active);

	const committed = useRef<Projection | undefined>(undefined);
	const projection = useMemo(() => {
		const prev = committed.current;
		return projectSegments(
			visible,
			sessionTools,
			{ running: running && !sendingNow, isPinned: isPinnedCall },
			prev?.segments,
		);
	}, [visible, sessionTools, running, sendingNow]);
	const segments = useMemo(
		() => (sendingItem ? projection.segments.concat({ type: "item", item: sendingItem }) : projection.segments),
		[projection, sendingItem],
	);
	const status = useMemo(
		() =>
			liveStatus(
				{
					status: running && !waiting ? "running" : "idle",
					compacting,
					retry: session?.retry,
					workingMessage: session?.workingMessage,
				},
				sendingNow,
			),
		[running, waiting, compacting, session?.retry, session?.workingMessage, sendingNow],
	);
	// The timer counts the stretch that runs: from the user message, or from the subagent results that resumed
	// the turn (decisions D55).
	const tail = segments.at(-1);
	// Old gateways have no per-call snapshot. Only attach their list to a visible,
	// successful plan call, never to an unrelated question at the bottom.
	const legacyTodo = useMemo(() => {
		if (
			!todo ||
			todo.callId ||
			!progress.length ||
			!Array.isArray(todo.items) ||
			!todo.items.length ||
			!todo.items.every(
				(item) =>
					typeof item?.step === "string" && (item.description === undefined || typeof item.description === "string"),
			) ||
			(todo.explanation !== undefined && typeof todo.explanation !== "string")
		)
			return;
		return segments.findLast(
			(segment) =>
				segment.type === "turn" &&
				!segment.turn.todo &&
				turnCalls(segment.turn).some(
					(call) => call.name === "update_plan" && sessionTools[call.toolCallId]?.status === "done",
				),
		);
	}, [todo, progress.length, segments, sessionTools]);
	const startedAt =
		sendingItem?.timestamp ??
		(running
			? tail?.type === "turn" && tail.turn.status === "running"
				? tail.turn.liveStartedAt
				: items.findLast((item) => item.kind === "user")?.timestamp
			: undefined);
	const open = useSummaryChoices(sessionId);
	const rowProjection = useMemo(() => {
		const prev = committed.current;
		return projectRows(segments, prev?.rows, status && { status, startedAt }, legacyTodo, open);
	}, [segments, status, startedAt, legacyTodo, open]);
	useLayoutEffect(() => {
		committed.current = { segments: projection, rows: rowProjection };
	}, [projection, rowProjection]);
	const { rows, turns } = rowProjection;

	/** The tool states a row shows (its calls and the calls they made), so rows re-render only for their own. */
	const toolsFor = (ids: Iterable<string>): Tools => {
		const tools: Tools = Object.create(null);
		const add = (id: string) => {
			const tool = sessionTools[id];
			if (tool) tools[id] = tool;
			for (const child of childToolsOf(sessionTools, id)) add(child.toolCallId);
		};
		for (const id of ids) add(id);
		return tools;
	};
	const turnTools = (turn: Turn): Tools =>
		toolsFor(
			turn.items.flatMap((item) =>
				item.blocks.flatMap((block) => (block.type === "toolCall" ? [block.toolCallId] : [])),
			),
		);

	// The last reply can be regenerated by resending the user message before it.
	const regenerate = useMemo(() => {
		if (!idle || !actions) return undefined;
		const lastAssistant = items.findLastIndex((i) => i.kind === "assistant");
		const lastUser = items.findLastIndex((i) => i.kind === "user");
		const user = items[lastUser];
		if (lastAssistant < lastUser || user?.kind !== "user") return undefined;
		return () => void actions.edit(user.id, user.text).catch(() => undefined);
	}, [idle, items, actions]);
	// A failed or stopped last turn can instead be resumed in place, keeping its tool calls and file changes.
	const currentTurn = segments.findLast((segment) => segment.type === "turn" || segment.item.kind === "user");
	const continueTurn = useMemo(() => {
		if (!idle || tail?.type !== "turn") return undefined;
		if (tail.turn.status !== "failed" && tail.turn.status !== "stopped") return undefined;
		return actions?.resume;
	}, [idle, tail, actions]);
	const [confirmRegenerate, setConfirmRegenerate] = useState(false);
	const requestRegenerate = useMemo(() => (regenerate ? () => setConfirmRegenerate(true) : undefined), [regenerate]);

	const count = rows.length;
	const {
		readingTurn,
		locate,
		loadEarlier,
		virtualizer,
		scroller,
		located,
		anchorGroup,
		showScrollToBottom,
		scrollToBottom,
		events,
		pageStatus,
		retryPage,
	} = useReading(rows, turns, sessionId, compact, !!sendingItem, reveal, omitted);
	const lastFooterKey = rows.findLast((row) => row.kind === "footer")?.key;
	const renderRow = (row: Row, fresh: boolean) => {
		switch (row.kind) {
			case "summary":
				return <TurnSummary row={row} snapshot={row.turn.todo?.snapshot ?? todo} />;
			case "todo": {
				const saved = row.turn.todo;
				if (
					sessionId &&
					todo &&
					progress.length &&
					currentTurn?.type === "turn" &&
					row.turn === currentTurn.turn &&
					// The extension and recorded tool result can arrive in separate frames.
					(todo.callId === saved?.callId ||
						(todo.callId &&
							row.turn.items.some((item) =>
								item.blocks.some((block) => block.type === "toolCall" && block.toolCallId === todo.callId),
							)))
				)
					return progress.map((entry) => (
						<SessionContent key={entry.id} component={entry.component} sessionId={sessionId} />
					));
				const snapshot = saved?.snapshot ?? todo;
				return snapshot ? <TaskHistory snapshot={snapshot} /> : null;
			}
			case "user":
			case "notice":
				// The message being sent cannot be edited until it is real.
				return (
					<ItemRow
						row={row}
						idle={idle && row.item !== sendingItem}
						cwd={session?.cwd}
						actions={actions}
						branch={row.kind === "user" ? branches.get(row.item.id) : undefined}
					/>
				);
			case "group":
				return (
					<ProcessGroup
						group={row.group}
						onToggle={anchorGroup}
						cwd={session?.cwd}
						tools={toolsFor(row.group.steps.flatMap((step) => (step.type === "thought" ? [] : [step.call.toolCallId])))}
						pending={pendingApprovals}
					/>
				);
			case "reply":
				return (
					<div className="conversation-text">
						<Markdown
							text={row.reply.text}
							streaming={row.reply.streaming}
							reveal={fresh}
							cwd={session?.cwd}
							allowFiles={!!session}
							replySessionId={sessionId}
						/>
					</div>
				);
			case "turnNotice":
				return row.item.subagent ? <SubagentNoticeLine info={row.item.subagent} /> : <Notice item={row.item} />;
			case "pinned": {
				const request = session?.pendingInteractions.find(
					(i) => (i.kind === "ask" || i.kind === "plan_approval") && i.toolCallId === row.call.toolCallId,
				);
				return (
					<PinnedRow
						call={row.call}
						tools={toolsFor([row.call.toolCallId])}
						pending={pendingApprovals}
						waiting={request?.kind === "ask" || request?.kind === "plan_approval" ? request.kind : undefined}
					/>
				);
			}
			case "footer": {
				const last = row.key === lastFooterKey && row.last;
				return (
					<TurnFooter
						summarized={row.summarized}
						sessionId={sessionId}
						turn={row.turn}
						tools={turnTools(row.turn)}
						turnDiff={turnDiffFor(row.turn, sessionTools, session?.turnDiffs)}
						cwd={session?.cwd}
						last={last}
						regenerate={last ? requestRegenerate : undefined}
						continueTurn={last ? continueTurn : undefined}
					/>
				);
			}
			case "status":
				return <StatusLine status={row.status} startedAt={row.startedAt} />;
		}
	};

	return (
		<div className="@container/transcript relative flex min-h-0 flex-1 flex-col">
			{pageStatus && reveal && (
				<div
					className="absolute inset-x-0 top-1 z-10 mx-auto w-fit rounded-full bg-background px-3 text-xs shadow-sm"
					role="status"
				>
					{pageStatus === "loading" ? (
						t("common.loading")
					) : (
						<Button size="sm" variant="ghost" onClick={retryPage}>
							{t("common.retry")}
						</Button>
					)}
				</div>
			)}
			<section
				aria-label={t("chat.transcript")}
				{...events}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users can scroll the conversation
				tabIndex={0}
				ref={scroller}
				className="argon-chat min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] [scrollbar-gutter:stable]"
			>
				<TranscriptSessionContext.Provider value={sessionId}>
					<Virtualizer {...virtualizer} data={{ length: count }} bufferSize={1000}>
						{(_: unknown, index: number) => {
							const row = rows[index];
							if (!row) return <div key={`missing-${index}`} />;
							// A page boundary is an ordinary user gap even before its predecessor mounts.
							const gap = rowGap(row, index === 0 && reveal ? row : rows[index - 1]);
							const rail = processRailPosition(rows, index);
							return (
								<TranscriptRow
									key={row.key}
									row={row}
									appended={isAppendedRow(rows, index, committed.current?.rows.rows)}
									rail={rail}
									render={renderRow}
									data-row-key={row.key}
									data-kind={row.kind}
									style={{ paddingTop: gap }}
									className={cn(
										"flow-root motion-safe:transition-colors",
										compact ? "px-3" : "conversation-width",
										index === count - 1 && "pb-6",
										row.key === located?.key && "rounded-lg bg-primary/8 ring-1 ring-primary/35",
									)}
								/>
							);
						}}
					</Virtualizer>
				</TranscriptSessionContext.Provider>
				<Dialog open={confirmRegenerate && regenerate !== undefined} onOpenChange={setConfirmRegenerate}>
					<DialogContent className="sm:max-w-md">
						<DialogHeader>
							<DialogTitle>{t("chat.confirmRegenerateTitle")}</DialogTitle>
							<DialogDescription>{t("chat.confirmRegenerateDescription")}</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button variant="outline" onClick={() => setConfirmRegenerate(false)}>
								{t("common.cancel")}
							</Button>
							<Button
								variant="destructive"
								onClick={() => {
									setConfirmRegenerate(false);
									regenerate?.();
								}}
							>
								{t("chat.regenerate")}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</section>
			{!compact && turns.length > 0 && turns.length + omitted > 1 && (
				<TurnRail
					turns={turns}
					current={readingTurn - omitted}
					locate={locate}
					omitted={omitted}
					loadEarlier={reveal ? loadEarlier : undefined}
				/>
			)}
			<Button
				type="button"
				variant="outline"
				size="icon-sm"
				aria-label={t("chat.scrollToBottom")}
				title={t("chat.scrollToBottom")}
				tabIndex={showScrollToBottom ? 0 : -1}
				aria-hidden={!showScrollToBottom}
				onClick={scrollToBottom}
				className={cn(
					"absolute bottom-3 right-[max(0.25rem,calc((100%-49rem)/2))] z-10 size-6 rounded-full border-border/80 bg-background shadow-sm transition-[opacity,translate,background-color] duration-150 hover:bg-muted",
					showScrollToBottom ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0",
				)}
			>
				<ArrowDown className="size-4" />
			</Button>
		</div>
	);
}
