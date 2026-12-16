/**
 * The conversation as a virtual list (decisions D45). `lib/transcript` decides every row: grouping,
 * folding and the live status; this file only keeps the user's open choices, follows new output and
 * draws each row.
 */

import type { BranchPoint, SessionState, TranscriptItem } from "@argonium/shared";
import { ArrowDown, CircleAlert } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Virtualizer, type VirtualizerHandle } from "virtua";
import { Collapse } from "@/components/Collapse";
import { Markdown } from "@/components/Markdown";
import { RenderBoundary } from "@/components/RenderBoundary";
import { SubagentNoticeLine } from "@/components/subagents/SubagentNotice";
import { isPinnedCall, ToolCallCard } from "@/components/ToolCallCard";
import { Notice } from "@/components/transcript/Notice";
import { ProcessGroup, sameTools } from "@/components/transcript/ProcessGroup";
import { StatusLine } from "@/components/transcript/StatusLine";
import { rowGap } from "@/components/transcript/spacing";
import { TurnFooter } from "@/components/transcript/TurnFooter";
import { TurnHeader } from "@/components/transcript/TurnHeader";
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
import { useScrollAnchor } from "@/lib/scroll-anchor";
import { useLinger } from "@/lib/steady";
import { type TranscriptActions, transcriptActions } from "@/lib/transcript/actions";
import { projectSegments, turnDiffFor } from "@/lib/transcript/build";
import { readingPosition, rememberPosition, transcriptCache } from "@/lib/transcript/cache";
import { resetItems } from "@/lib/transcript/disclosure";
import { useTurnFoldMode } from "@/lib/transcript/fold-mode";
import { capturePosition, resolvePosition } from "@/lib/transcript/reading-position";
import { liveStatus, projectRows } from "@/lib/transcript/rows";
import { TranscriptSessionContext } from "@/lib/transcript/session-context";
import type { CallRef, Row, Segment, Tools, Turn } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { findTreeNodeForEntry, useTreeView } from "@/stores/tree-view";
import { childToolsOf } from "@/tools/registry";

const emptyTools: Tools = {};
const isPinned = (call: CallRef) => isPinnedCall(call);
const SCROLL_TO_BOTTOM_THRESHOLD = 80;

const PinnedRow = memo(
	function PinnedRow({ call, tools, pending }: { call: CallRef; tools: Tools; pending: ReadonlySet<string> }) {
		return (
			<ToolCallCard call={call} tool={tools[call.toolCallId]} pinned awaitingApproval={pending.has(call.toolCallId)} />
		);
	},
	(prev, next) =>
		prev.pending === next.pending &&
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

function itemEntryId(item: TranscriptItem): string {
	return item.entryId ?? item.id;
}

/** The entry a row stands for, for syncing the session tree with the scroll position. */
function rowEntryId(rows: readonly Row[], index: number): string | undefined {
	for (let i = Math.min(index, rows.length - 1); i >= 0; i -= 1) {
		const row = rows[i];
		if (!row || row.kind === "status") continue;
		if (row.kind === "user" || row.kind === "notice") {
			if (row.item.id !== "sending") return itemEntryId(row.item);
			continue;
		}
		if (row.kind === "turnNotice") return itemEntryId(row.item);
		const first = row.turn.items[0];
		return first ? itemEntryId(first) : undefined;
	}
	return undefined;
}

function rowHasEntry(row: Row, ids: ReadonlySet<string>): boolean {
	if (row.kind === "status") return false;
	if (row.kind === "user" || row.kind === "notice" || row.kind === "turnNotice") {
		return ids.has(itemEntryId(row.item)) || ids.has(row.item.id);
	}
	if ("folded" in row && row.folded) return false;
	return row.turn.items.some((item) => ids.has(itemEntryId(item)) || ids.has(item.id));
}

/** The nearest row before `index` that is on screen (not shut by its turn's fold). */
function previousShown(rows: readonly Row[], index: number): Row | undefined {
	for (let i = index - 1; i >= 0; i--) {
		const row = rows[i];
		if (row && !("folded" in row && row.folded)) return row;
	}
	return undefined;
}

interface Projection {
	segments: ReturnType<typeof projectSegments>;
	rows: ReturnType<typeof projectRows>;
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
		const users = session.items.reduce((n, item) => n + Number(item.kind === "user"), 0);
		if (users !== sending.userCount) return undefined;
		return { kind: "user", id: "sending", text: sending.text, imageCount: 0, timestamp: Date.now() };
	}, [sending, session.items]);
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
	const compacting = session?.compacting ?? false;
	const branches = useMemo(() => {
		const points = new Map<string, BranchPoint>();
		if (session?.userBranches?.length) {
			let ordinal = 0;
			for (const item of items) {
				if (item.kind !== "user") continue;
				const point = session.userBranches[ordinal++];
				if (point) points.set(item.id, point);
			}
		}
		return points;
	}, [items, session?.userBranches]);
	const sendingNow = sendingItem !== undefined;
	const pendingApprovals = useMemo(
		() => new Set(session?.pendingInteractions.flatMap((i) => (i.kind === "tool_approval" ? [i.toolCallId] : []))),
		[session?.pendingInteractions],
	);
	// Manual compaction runs while idle, so it gets the status line too.
	const idle = !active && !compacting;
	// For drawing only: a run that ends and is continued right away (an extension resuming it) stays one run
	// on screen, and a real end swaps the status line for the footer in one step. Actions use `idle`.
	const running = useLinger(active);

	const [choicesVersion, bumpChoices] = useReducer((n: number) => n + 1, 0);
	const choices = useMemo(() => transcriptCache(sessionId), [sessionId]);
	const committed = useRef<Projection | undefined>(undefined);
	const projection = useMemo(() => {
		const prev = committed.current;
		return projectSegments(items, sessionTools, { running: running && !sendingNow, isPinned }, prev?.segments);
	}, [items, sessionTools, running, sendingNow]);
	const segments = useMemo(
		() => (sendingItem ? projection.segments.concat({ type: "item", item: sendingItem }) : projection.segments),
		[projection, sendingItem],
	);
	const status = useMemo(
		() =>
			liveStatus(
				{
					status: running ? "running" : "idle",
					compacting,
					retry: session?.retry,
					workingMessage: session?.workingMessage,
				},
				sendingNow,
			),
		[running, compacting, session?.retry, session?.workingMessage, sendingNow],
	);
	// The timer counts the stretch that runs: from the user message, or from the subagent results that resumed
	// the turn (decisions D55).
	const tail = segments.at(-1);
	const startedAt =
		sendingItem?.timestamp ??
		(running
			? tail?.type === "turn" && tail.turn.status === "running"
				? tail.turn.liveStartedAt
				: items.findLast((item) => item.kind === "user")?.timestamp
			: undefined);
	const foldMode = useTurnFoldMode();
	const rowProjection = useMemo(() => {
		const prev = committed.current;
		return projectRows(segments, choices, choicesVersion, foldMode, prev?.rows, status && { status, startedAt });
	}, [segments, choices, choicesVersion, foldMode, status, startedAt]);
	useLayoutEffect(() => {
		committed.current = { segments: projection, rows: rowProjection };
	}, [projection, rowProjection]);
	const rows = rowProjection.rows;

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

	const scroller = useRef<HTMLElement>(null);
	const anchor = useScrollAnchor(scroller);
	// Whether the list follows new output. Only the user unpins it (scrolling up); reaching the bottom again,
	// End or sending a message pins it. Judging by distance alone loses to streaming: small wheel steps stay
	// within the threshold and the next resize pulls the view back down.
	const pinned = useRef(true);
	const toggleTurn = (turn: Turn, rowKey: string, open: boolean) => {
		pinned.current = false;
		anchor(rowKey);
		choices.turns.set(turn.id, !open);
		// Closing a turn resets what was opened inside it: its groups, and the calls and thoughts in them.
		if (open) {
			const items: string[] = [];
			for (const entry of turn.entries) {
				if (entry.type !== "group") continue;
				choices.groups.delete(entry.group.key);
				for (const step of entry.group.steps)
					items.push(
						step.type === "thought"
							? `thought:${step.key}`
							: step.type === "script"
								? `script:${step.call.toolCallId}`
								: `call:${step.call.toolCallId}`,
					);
			}
			if (sessionId) resetItems(sessionId, items);
		}
		bumpChoices();
	};
	const toggleGroup = (groupKey: string, rowKey: string, open: boolean) => {
		pinned.current = false;
		anchor(rowKey);
		choices.groups.set(groupKey, !open);
		bumpChoices();
	};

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
	const lastTurn = segments.findLast(
		(segment): segment is Extract<Segment, { type: "turn" }> => segment.type === "turn",
	);
	const continueTurn = useMemo(() => {
		if (!idle || !lastTurn || segments.at(-1) !== lastTurn) return undefined;
		if (lastTurn.turn.status !== "failed" && lastTurn.turn.status !== "stopped") return undefined;
		return actions?.resume;
	}, [idle, lastTurn, segments, actions]);
	const [confirmRegenerate, setConfirmRegenerate] = useState(false);
	const requestRegenerate = useMemo(() => (regenerate ? () => setConfirmRegenerate(true) : undefined), [regenerate]);

	const count = rows.length;
	const countRef = useRef(count);
	countRef.current = count;
	const list = useRef<VirtualizerHandle>(null);
	const lastOffset = useRef(0);
	const touchY = useRef<number>(undefined);
	const [showScrollToBottom, setShowScrollToBottom] = useState(false);
	const smoothScrollingToBottom = useRef(false);
	const smoothScrollTimer = useRef<number | undefined>(undefined);
	const clearSmoothScroll = useCallback(() => {
		smoothScrollingToBottom.current = false;
		if (smoothScrollTimer.current !== undefined) {
			window.clearTimeout(smoothScrollTimer.current);
			smoothScrollTimer.current = undefined;
		}
	}, []);
	useEffect(() => clearSmoothScroll, [clearSmoothScroll]);
	const syncScrollToBottom = useCallback((distance: number) => {
		setShowScrollToBottom(!pinned.current && distance > SCROLL_TO_BOTTOM_THRESHOLD);
	}, []);
	const locatingUntilRef = useRef(0);
	const [located, setLocated] = useState<{ key: string; smooth: boolean }>();
	const cancelLocate = useCallback(() => {
		locatingUntilRef.current = 0;
	}, []);
	const unpin = () => {
		pinned.current = false;
		clearSmoothScroll();
	};
	const cache = useMemo(() => choices.heights, [choices]);
	useLayoutEffect(() => {
		const handle = list.current;
		if (!handle) return;
		// Only the main conversation owns its position. A compact preview can be open at the same time.
		const id = compact ? undefined : sessionId;
		const saved = id && readingPosition(id);
		const target = saved && resolvePosition(committed.current?.rows.rows ?? [], saved);
		if (target) {
			// Set this before follow runs, including the first virtualizer measurements.
			pinned.current = false;
			handle.scrollToIndex(target.index, { align: "start", offset: target.offset });
		}
		return () => {
			// StrictMode may tear down the initial mount before the list has measured anything.
			if (!handle.viewportSize) return;
			choices.heights = handle.cache;
			if (id) {
				const position = pinned.current ? undefined : capturePosition(committed.current?.rows.rows ?? [], handle);
				rememberPosition(id, choices, position);
			}
		};
	}, [choices, compact, sessionId]);
	useLayoutEffect(() => {
		if (sendingItem) {
			cancelLocate();
			pinned.current = true;
			clearSmoothScroll();
			setShowScrollToBottom(false);
		}
	}, [sendingItem, clearSmoothScroll, cancelLocate]);
	// When a running turn ends and folds by itself, its answer stays where it is on screen (a view pinned to
	// the bottom already keeps it: the list follows the end).
	const runningTurn = useRef<string>(undefined);
	useLayoutEffect(() => {
		const current = lastTurn?.turn.status === "running" ? lastTurn.turn.id : undefined;
		const ended = runningTurn.current;
		runningTurn.current = current;
		if (!ended || current === ended || pinned.current) return;
		const target =
			rows.find((row) => row.kind === "reply" && row.turn.id === ended && row.reply.final) ??
			rows.find((row) => row.kind === "footer" && row.turn.id === ended);
		if (target) anchor(target.key);
	}, [rows, lastTurn, anchor]);
	const follow = useCallback(() => {
		if (smoothScrollingToBottom.current) return;
		const handle = list.current;
		if (pinned.current && count) {
			handle?.scrollToIndex(count - 1, { align: "end" });
			setShowScrollToBottom(false);
			return;
		}
		if (!pinned.current && handle) {
			const distance = handle.scrollSize - handle.scrollOffset - handle.viewportSize;
			syncScrollToBottom(distance);
		}
	}, [count, syncScrollToBottom]);
	useLayoutEffect(follow, [follow]);

	const scrollToBottom = useCallback(() => {
		cancelLocate();
		const handle = list.current;
		if (!count || !handle) return;
		pinned.current = true;
		setShowScrollToBottom(false);
		clearSmoothScroll();
		smoothScrollingToBottom.current = true;
		handle.scrollToIndex(count - 1, { align: "end", smooth: true });
		smoothScrollTimer.current = window.setTimeout(() => {
			smoothScrollTimer.current = undefined;
			smoothScrollingToBottom.current = false;
			const currentHandle = list.current;
			const latest = countRef.current;
			if (!pinned.current || !currentHandle || !latest) return;
			const distance = currentHandle.scrollSize - currentHandle.scrollOffset - currentHandle.viewportSize;
			if (distance > 2) currentHandle.scrollToIndex(latest - 1, { align: "end" });
		}, 800);
	}, [count, clearSmoothScroll, cancelLocate]);

	// Bidirectional sync between chat transcript and session tree.
	const scrollChatRequest = useTreeView((s) =>
		!compact && sessionId && s.scrollChatRequest?.sessionId === sessionId ? s.scrollChatRequest : undefined,
	);
	const scrollSyncTimerRef = useRef<number | undefined>(undefined);
	const rowsRef = useRef(rows);
	rowsRef.current = rows;

	useEffect(() => {
		return () => {
			if (scrollSyncTimerRef.current !== undefined) {
				window.clearTimeout(scrollSyncTimerRef.current);
				scrollSyncTimerRef.current = undefined;
			}
		};
	}, []);

	useEffect(() => {
		const handle = list.current;
		if (!handle || !scrollChatRequest || scrollChatRequest.sessionId !== sessionId || count === 0) return;
		const idSet = new Set(scrollChatRequest.entryIds);
		let targetIndex = rows.findIndex((row) => rowHasEntry(row, idSet));
		if (targetIndex < 0 && scrollChatRequest.userOrdinal !== undefined) {
			let seen = 0;
			targetIndex = rows.findIndex((row) => {
				if (row.kind !== "user" || row.item.id === "sending") return false;
				return seen++ === scrollChatRequest.userOrdinal;
			});
		}
		const targetRow = rows[targetIndex];
		if (targetRow?.kind === "turnNotice" && targetRow.folded) {
			// Subagent results can be hidden inside a settled turn. Wait for its open rows.
			choices.turns.set(targetRow.turn.id, true);
			bumpChoices();
			return;
		}
		// Handled once: the list remounts on every session switch, and a request left in the store would scroll
		// it back to that entry each time. Kept until handled, since it may be made while the list is not
		// mounted (leaving the expanded inspector).
		if (useTreeView.getState().scrollChatRequest?.nonce !== scrollChatRequest.nonce) return;
		useTreeView.setState({ scrollChatRequest: undefined });
		if (!targetRow) return;
		pinned.current = false;
		clearSmoothScroll();
		locatingUntilRef.current = performance.now() + 900;
		const distance = Math.abs(handle.getItemOffset(targetIndex) - handle.scrollOffset);
		const smooth = distance < handle.viewportSize * 1.5;
		handle.scrollToIndex(targetIndex, { align: "start", smooth });
		setLocated({ key: targetRow.key, smooth });
	}, [scrollChatRequest, sessionId, count, clearSmoothScroll, rows, choices]);

	// Keep the correction and highlight alive after the one-shot store request is consumed.
	useEffect(() => {
		if (!located) return;
		const correct = window.setTimeout(
			() => {
				const handle = list.current;
				if (!handle || performance.now() >= locatingUntilRef.current) return;
				const index = rowsRef.current.findIndex((row) => row.key === located.key);
				if (index < 0) return;
				const offset = handle.getItemOffset(index);
				if (offset < handle.scrollOffset - 12 || offset > handle.scrollOffset + handle.viewportSize - 32) {
					handle.scrollToIndex(index, { align: "start" });
				}
			},
			located.smooth ? 420 : 120,
		);
		const flash = window.setTimeout(() => setLocated(undefined), 1600);
		return () => {
			window.clearTimeout(correct);
			window.clearTimeout(flash);
		};
	}, [located]);

	const lastFooterKey = rows.findLast((row) => row.kind === "footer")?.key;
	const renderRowContent = (row: Row) => {
		switch (row.kind) {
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
			case "turnHeader":
				return <TurnHeader turn={row.turn} open={row.open} onToggle={() => toggleTurn(row.turn, row.key, row.open)} />;
			case "group":
				return (
					<ProcessGroup
						group={row.group}
						open={row.open}
						onToggle={() => toggleGroup(row.group.key, row.key, row.open)}
						tools={toolsFor(row.group.steps.flatMap((step) => (step.type === "thought" ? [] : [step.call.toolCallId])))}
						pending={pendingApprovals}
					/>
				);
			case "reply":
				return (
					<Markdown text={row.reply.text} streaming={row.reply.streaming} cwd={session?.cwd} allowFiles={!!session} />
				);
			case "turnNotice":
				return row.item.subagent ? <SubagentNoticeLine info={row.item.subagent} /> : <Notice item={row.item} />;
			case "pinned":
				return <PinnedRow call={row.call} tools={toolsFor([row.call.toolCallId])} pending={pendingApprovals} />;
			case "footer": {
				const last = row.key === lastFooterKey && row.last;
				return (
					<TurnFooter
						turn={row.turn}
						tools={turnTools(row.turn)}
						turnDiff={turnDiffFor(row.turn, sessionTools, session?.turnDiffs)}
						cwd={session?.cwd}
						last={last}
						locate={actions?.locate}
						regenerate={last ? requestRegenerate : undefined}
						continueTurn={last ? continueTurn : undefined}
					/>
				);
			}
			case "status":
				return <StatusLine status={row.status} startedAt={row.startedAt} />;
		}
	};
	const renderRow = (row: Row) => (
		<RenderBoundary
			fallback={() => (
				<div className="flex items-center gap-1.5 text-sm text-muted-foreground">
					<CircleAlert className="size-3.5" />
					{t("chat.renderFailed")}
				</div>
			)}
		>
			{renderRowContent(row)}
		</RenderBoundary>
	);

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<section
				aria-label={t("chat.transcript")}
				onKeyDown={(event) => {
					const target = event.target;
					if (target instanceof HTMLElement && (target.closest("input, textarea") || target.isContentEditable)) return;
					if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", " ", "Home", "End"].includes(event.key)) cancelLocate();
					if (event.key === "ArrowUp" || event.key === "PageUp" || (event.key === " " && event.shiftKey)) unpin();
					if (event.key !== "Home" && event.key !== "End") return;
					event.preventDefault();
					pinned.current = event.key === "End";
					if (event.key === "End") {
						clearSmoothScroll();
						setShowScrollToBottom(false);
					}
					if (count)
						list.current?.scrollToIndex(event.key === "Home" ? 0 : count - 1, {
							align: event.key === "Home" ? "start" : "end",
						});
				}}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users can focus and scroll the transcript.
				tabIndex={0}
				onPointerDown={cancelLocate}
				onWheel={(event) => {
					if (event.deltaY !== 0) cancelLocate();
					if (event.deltaY < 0) unpin();
				}}
				onTouchStart={(event) => {
					touchY.current = event.touches[0]?.clientY;
				}}
				onTouchMove={(event) => {
					const y = event.touches[0]?.clientY;
					if (y !== undefined && touchY.current !== undefined && y > touchY.current) unpin();
					touchY.current = y;
				}}
				ref={scroller}
				className="argon-chat min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] [scrollbar-gutter:stable]"
			>
				<TranscriptSessionContext.Provider value={sessionId}>
					<Virtualizer
						cache={cache}
						data={{ length: count }}
						ref={list}
						bufferSize={1000}
						onResize={follow}
						onScroll={(offset: number) => {
							const handle = list.current;
							if (!handle) return;
							const distance = handle.scrollSize - offset - handle.viewportSize;
							// Moving up away from the bottom (e.g. dragging the scrollbar) unpins; the content shrinking under
							// a pinned view also moves up, but leaves it at the bottom. Moving down near the bottom pins again.
							if (smoothScrollingToBottom.current) {
								// Moving up during the smooth scroll can only be the user (e.g. dragging the scrollbar).
								if (offset < lastOffset.current && distance > 1) unpin();
								else if (distance <= 2) clearSmoothScroll();
							} else if (performance.now() >= locatingUntilRef.current) {
								// Programmatic jumps can move in either direction while rows are measured.
								if (offset < lastOffset.current && distance > 1) unpin();
								else if (offset > lastOffset.current && distance < SCROLL_TO_BOTTOM_THRESHOLD) pinned.current = true;
							}
							lastOffset.current = offset;
							syncScrollToBottom(distance);

							if (!compact && sessionId && scrollSyncTimerRef.current === undefined) {
								scrollSyncTimerRef.current = window.setTimeout(() => {
									scrollSyncTimerRef.current = undefined;
									if (performance.now() < locatingUntilRef.current) return;
									const treeState = useTreeView.getState();
									if (!treeState.syncWithChat || useApp.getState().activeSessionId !== sessionId) return;
									const panelState = useSidePanel.getState();
									if (!(panelState.open && panelState.tab === "tree")) return;
									const currentHandle = list.current;
									if (!currentHandle) return;
									const idx = currentHandle.findItemIndex(lastOffset.current + currentHandle.viewportSize * 0.35);
									const entryId = rowEntryId(rowsRef.current, idx);
									if (!entryId) return;
									const node = findTreeNodeForEntry(treeState.snapshots[sessionId], entryId);
									const current = treeState.scrollHighlight;
									if (node && (current?.sessionId !== sessionId || current.nodeId !== node.id)) {
										treeState.setScrollHighlight(sessionId, node.id);
										treeState.requestFocusNode(sessionId, node.id);
									}
								}, 100);
							}
						}}
					>
						{(_: unknown, index: number) => {
							const row = rows[index];
							if (!row) return <div key={`missing-${index}`} />;
							// Spaced from the last row on screen: rows a folded turn hides take no room.
							const gap = rowGap(row, previousShown(rows, index));
							const foldable = "folded" in row && row.folded !== undefined;
							return (
								<div
									key={row.key}
									data-row-key={row.key}
									data-kind={row.kind}
									style={foldable ? undefined : { paddingTop: gap }}
									className={cn(
										"mx-auto flow-root w-full max-w-3xl transition-colors duration-500",
										compact ? "px-3" : "px-6",
										index === count - 1 && (compact ? "pb-6" : "pb-10"),
										row.key === located?.key && "rounded-lg bg-primary/8 ring-1 ring-primary/35",
									)}
								>
									{foldable ? (
										// The turn's fold opens and shuts each row it controls, gap included, with one motion.
										<Collapse open={!row.folded}>
											<div style={{ paddingTop: gap }}>{renderRow(row)}</div>
										</Collapse>
									) : (
										renderRow(row)
									)}
								</div>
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
					"absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border-border/80 bg-background/90 shadow-sm backdrop-blur-sm transition-all duration-150 hover:bg-muted",
					showScrollToBottom ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0",
				)}
			>
				<ArrowDown className="size-4" />
			</Button>
		</div>
	);
}
