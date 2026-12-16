import type {
	SessionState,
	SessionTreeNodeSummary,
	SessionTreeStepSummary,
	SessionTreeSummary,
} from "@argonium/shared";
import {
	Brain,
	ChevronRight,
	CircleAlert,
	Code2,
	Loader2,
	LocateFixed,
	Maximize2,
	MessageSquare,
	MoreHorizontal,
	Search,
	Tag,
	Wrench,
	X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { VList, type VListHandle } from "virtua";
import { BranchPill } from "@/components/inspector/BranchPill";
import { isContinuedTurn, nodeTitle, requestSummary, subagentResultHandles } from "@/components/inspector/labels";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDuration, formatNumber, formatTokens } from "@/lib/format";
import {
	type ActiveTrajectoryRow,
	buildActiveTrajectory,
	buildOutlineRows,
	filterTrajectoryNodes,
	type OutlineRow,
} from "@/lib/trajectory";
import { cacheHitPercent } from "@/lib/tree-stats";
import { buildTurnTimeline, type RequestTiming, requestTiming, timingSpan } from "@/lib/tree-steps";
import { cn } from "@/lib/utils";
import { useSidePanel } from "@/stores/side-panel";
import { inspectorAnchor, rememberInspectorAnchor, useTreeView } from "@/stores/tree-view";

/** The focus request the list last scrolled to (see the effect in TrajectoryList). */
let lastFocusedNonce = 0;

/** Large inputs that barely hit the cache usually mean the prompt prefix changed. */
function isLowCacheHit(usage: SessionTreeNodeSummary["totalUsage"], hitRate: number | undefined): boolean {
	if (!usage || hitRate === undefined) return false;
	return usage.input + usage.cacheRead + usage.cacheWrite >= 4000 && hitRate < 20;
}

function formatDelta(delta: number): string {
	return delta > 0 ? `+${formatTokens(delta)}` : `−${formatTokens(Math.abs(delta))}`;
}

/** Where a request's model time (solid) and tool time (light) fall within its turn. */
function TimingBar({
	timing,
	span,
	className,
}: {
	timing: RequestTiming;
	span?: { start: number; end: number };
	className?: string;
}) {
	const total = span ? span.end - span.start : 0;
	const segment = (from: number | undefined, to: number | undefined) => {
		if (!span || from === undefined || to === undefined || total <= 0) return undefined;
		const left = Math.min(((from - span.start) / total) * 100, 100);
		const width = ((to - from) / total) * 100;
		// At least a few pixels, so a fast step still shows where it happened; kept inside the track.
		return { left: `min(${left}%, calc(100% - 3px))`, width: `${width}%`, minWidth: "3px" };
	};
	const model = segment(timing.start, timing.modelEnd);
	const tools = segment(timing.toolStart, timing.toolEnd);
	return (
		<span aria-hidden="true" className={cn("relative h-1.5 shrink-0 rounded-full bg-muted", className)}>
			{tools && <span className="absolute inset-y-0 rounded-full bg-muted-foreground/30" style={tools} />}
			{model && <span className="absolute inset-y-0 rounded-full bg-foreground/55" style={model} />}
		</span>
	);
}

function RequestIcon({
	step,
	script,
	hasText,
	hasCalls,
}: {
	step: SessionTreeStepSummary;
	script: boolean;
	hasText: boolean;
	hasCalls: boolean;
}) {
	const base = "size-3 shrink-0";
	if (step.isError) return <CircleAlert className={cn(base, "text-destructive")} />;
	if (step.aborted) return <CircleAlert className={cn(base, "text-amber-500")} />;
	if (hasText) return <MessageSquare className={cn(base, "text-muted-foreground")} />;
	if (script) return <Code2 className={cn(base, "text-muted-foreground")} />;
	if (hasCalls) return <Wrench className={cn(base, "text-muted-foreground")} />;
	return <Brain className={cn(base, "text-muted-foreground")} />;
}

/**
 * The requests of one turn, one row each, under its row: what the model said (or the tools it called, with the
 * arguments when there is one), and a bar placing its model and tool time in the turn. Clicking opens the
 * request, which lists its calls.
 */
function TurnRequests({
	node,
	wide,
	selectedStepId,
	selectedToolCallId,
	onSelectStep,
}: {
	node: SessionTreeNodeSummary;
	wide: boolean;
	selectedStepId?: string;
	selectedToolCallId?: string;
	onSelectStep: (stepId: string) => void;
}) {
	const { t } = useTranslation();
	const timeline = useMemo(() => buildTurnTimeline(node.steps), [node.steps]);
	const timings = useMemo(
		() =>
			new Map(
				timeline.flatMap((item) => (item.type === "llm" ? [[item.step.entryId, requestTiming(item)] as const] : [])),
			),
		[timeline],
	);
	const span = useMemo(() => timingSpan([...timings.values()]), [timings]);
	const rowClass = (selected: boolean) =>
		cn(
			"group/req flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-[12px] transition-colors",
			selected ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
		);

	return (
		<div className="mt-0.5 mb-1 ml-[1.375rem] border-l pl-2">
			{timeline.map((item) => {
				if (item.type === "step") {
					if (item.step.kind === "user") return null;
					return (
						<button
							key={item.step.entryId}
							type="button"
							onClick={() => onSelectStep(item.step.entryId)}
							className={rowClass(selectedStepId === item.step.entryId && !selectedToolCallId)}
						>
							<Wrench className="size-3 shrink-0 text-muted-foreground" />
							<span className="min-w-0 flex-1 truncate text-muted-foreground">
								{item.step.preview || t("tree.stepKind.custom")}
							</span>
						</button>
					);
				}
				const { step, calls } = item;
				const timing = timings.get(step.entryId) ?? {};
				const summary = requestSummary(calls);
				const text = step.hasText || ("fullText" in step && step.fullText) ? step.preview : undefined;
				const hitRate = step.usage ? cacheHitPercent(step.usage) : undefined;
				const lowHit = isLowCacheHit(step.usage, hitRate);
				const start = timing.start ?? timing.toolStart;
				const end = timing.toolEnd ?? timing.modelEnd;
				const total = start !== undefined && end !== undefined ? end - start : step.durationMs;
				const toolMs =
					timing.toolStart !== undefined && timing.toolEnd !== undefined
						? timing.toolEnd - timing.toolStart
						: undefined;
				const timingTitle = [
					t("inspector.requestStepTooltip"),
					step.durationMs !== undefined
						? t("inspector.timingModel", { duration: formatDuration(step.durationMs) })
						: null,
					toolMs !== undefined ? t("inspector.timingTools", { duration: formatDuration(toolMs) }) : null,
					lowHit && hitRate !== undefined
						? `${t("inspector.metaCache", { percent: String(hitRate) })} · ${t("inspector.lowCacheHitHint")}`
						: null,
				]
					.filter(Boolean)
					.join(" · ");
				const isStepSelected = selectedStepId === step.entryId && !selectedToolCallId;
				return (
					<button
						key={step.entryId}
						type="button"
						title={timingTitle || undefined}
						onClick={() => onSelectStep(step.entryId)}
						className={rowClass(isStepSelected)}
					>
						<RequestIcon step={step} script={summary.script} hasText={Boolean(text)} hasCalls={calls.length > 0} />
						<span className="flex min-w-0 flex-1 items-baseline gap-1.5 truncate">
							{text ? (
								<>
									<span className="min-w-0 truncate text-foreground/90">{text}</span>
									{summary.tools && (
										<span className="max-w-[45%] min-w-0 shrink-[2] truncate font-mono text-[11px] text-muted-foreground">
											{summary.tools}
										</span>
									)}
								</>
							) : summary.tools ? (
								<>
									<span className="shrink-0 font-mono text-[11.5px] text-foreground/90">{summary.tools}</span>
									{summary.args && (
										<span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{summary.args}</span>
									)}
								</>
							) : (
								<span className="min-w-0 truncate text-muted-foreground italic">{step.preview}</span>
							)}
						</span>
						{lowHit && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-amber-500" />}
						<TimingBar timing={timing} span={span} className={wide ? "w-28" : "w-16"} />
						<span className="w-11 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
							{total !== undefined && total > 0 ? formatDuration(total) : ""}
						</span>
						<ChevronRight
							className={cn(
								"size-3 shrink-0 text-muted-foreground/60 transition-opacity",
								isStepSelected ? "opacity-100" : "opacity-0 group-hover/req:opacity-100",
							)}
						/>
					</button>
				);
			})}
		</div>
	);
}

function Segmented<T extends string>({
	value,
	options,
	onChange,
}: {
	value: T;
	options: { value: T; label: string }[];
	onChange: (value: T) => void;
}) {
	return (
		<div className="inline-flex shrink-0 rounded-md bg-muted p-0.5 text-[11px]">
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					aria-pressed={value === option.value}
					onClick={() => onChange(option.value)}
					className={cn(
						"rounded-[5px] px-2 py-0.5 transition-colors",
						value === option.value
							? "bg-background font-medium text-foreground shadow-xs"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

/**
 * The turns of the session as a flat list: the active branch (with branch switchers where it forks),
 * or the whole tree as an outline. Narrow in the side panel; with columns when expanded to the main area.
 */
export function TrajectoryList({
	session,
	snapshot,
	loading,
	wide = false,
}: {
	session: SessionState;
	snapshot: SessionTreeSummary | undefined;
	loading: boolean;
	wide?: boolean;
}) {
	const { t } = useTranslation();
	const viewMode = useTreeView((s) => s.viewMode);
	const setViewMode = useTreeView((s) => s.setViewMode);
	const expandCalls = useTreeView((s) => s.expandCalls);
	const toggleExpandCalls = useTreeView((s) => s.toggleExpandCalls);
	const syncWithChat = useTreeView((s) => s.syncWithChat);
	const toggleSyncWithChat = useTreeView((s) => s.toggleSyncWithChat);
	const selectedNodeId = useTreeView((s) => s.selectedNodeId);
	const selectedStepId = useTreeView((s) => s.selectedStepId);
	const selectedToolCallId = useTreeView((s) => s.selectedToolCallId);
	const expandedNodeIds = useTreeView((s) => s.expandedNodeIds);
	const setNodeExpanded = useTreeView((s) => s.setNodeExpanded);
	const selectNode = useTreeView((s) => s.selectNode);
	const focusRequest = useTreeView((s) => s.focusRequest);
	const scrollHighlight = useTreeView((s) =>
		s.scrollHighlight?.sessionId === session.sessionId ? s.scrollHighlight.nodeId : undefined,
	);
	const requestScrollChat = useTreeView((s) => s.requestScrollChat);
	const query = useTreeView((s) => s.query);
	const setQuery = useTreeView((s) => s.setQuery);
	const list = useRef<VListHandle>(null);

	const activeRows = useMemo(() => buildActiveTrajectory(snapshot), [snapshot]);
	const userOrdinalByNodeId = useMemo(() => {
		const map = new Map<string, number>();
		let ordinal = 0;
		for (const row of activeRows) {
			if (row.node.userEntryId) {
				map.set(row.node.id, ordinal);
				ordinal += 1;
			}
		}
		return map;
	}, [activeRows]);
	const outlineRows = useMemo(() => (viewMode === "outline" ? buildOutlineRows(snapshot) : []), [snapshot, viewMode]);
	const filteredActive = useMemo(() => filterTrajectoryNodes(activeRows, query), [activeRows, query]);
	const filteredOutline = useMemo(() => filterTrajectoryNodes(outlineRows, query), [outlineRows, query]);
	const rows = viewMode === "trajectory" ? filteredActive : filteredOutline;
	const restored = useRef(false);
	useLayoutEffect(() => {
		if (restored.current || !list.current || !rows.length) return;
		restored.current = true;
		const anchor = inspectorAnchor(session.sessionId);
		if (!anchor) return;
		const index = rows.findIndex((row) => row.node.id === anchor.nodeId);
		if (index >= 0) list.current.scrollToIndex(index, { offset: anchor.offset });
	}, [rows, session.sessionId]);

	useEffect(() => {
		if (!focusRequest || focusRequest.sessionId !== session.sessionId) return;
		if (focusRequest.nonce === lastFocusedNonce) return;
		const index = rows.findIndex((row) => row.node.id === focusRequest.nodeId);
		if (index < 0 || !list.current) return;
		// Module-wide, not per mount: the list remounts when the panel or session changes, and must not replay it.
		lastFocusedNonce = focusRequest.nonce;
		// Jump directly to distant turns instead of mounting every row along the way.
		const distance = Math.abs(list.current.getItemOffset(index) - list.current.scrollOffset);
		list.current.scrollToIndex(index, { align: "nearest", smooth: distance < list.current.viewportSize * 2 });
	}, [focusRequest, session.sessionId, rows]);

	const mutationsDisabled = session.readOnly || session.status === "running" || session.compacting;
	const searching = query.trim().length > 0;
	const [prevSearching, setPrevSearching] = useState(searching);
	const [searchExpanded, setSearchExpanded] = useState<Record<string, boolean>>({});
	if (prevSearching !== searching) {
		setPrevSearching(searching);
		setSearchExpanded({});
	}

	// Streaming replaces rows and changes item heights. Neither should undo a manual scroll.
	const selectedIndex = !wide && selectedNodeId ? rows.findIndex((row) => row.node.id === selectedNodeId) : -1;
	const viewport = useRef(0);
	const revealSelection = useCallback(() => {
		const handle = list.current;
		if (!handle || selectedIndex < 0 || !handle.viewportSize) return;
		const offset = handle.getItemOffset(selectedIndex);
		if (offset < handle.scrollOffset || offset + 32 > handle.scrollOffset + handle.viewportSize) {
			handle.scrollToIndex(selectedIndex, {
				align: handle.getItemSize(selectedIndex) > handle.viewportSize ? "start" : "nearest",
			});
		}
	}, [selectedIndex]);
	useEffect(() => {
		const frame = window.requestAnimationFrame(revealSelection);
		return () => window.cancelAnimationFrame(frame);
	}, [revealSelection]);

	const handleSelect = useCallback(
		(nodeId: string, stepId?: string, toolCallId?: string) => {
			selectNode(nodeId, stepId, toolCallId);
			if (wide) useSidePanel.getState().show("tree");
		},
		[selectNode, wide],
	);

	const renderMilestone = (row: ActiveTrajectoryRow) => {
		const { node, siblings, activeSiblingIndex } = row;
		const isSelected = selectedNodeId === node.id;
		return (
			<div className="flex items-center gap-2 px-1.5 py-1.5">
				<span className="h-px flex-1 bg-border" />
				<button
					type="button"
					onClick={() => handleSelect(node.id)}
					className={cn(
						"max-w-[75%] min-w-0 truncate rounded-full px-2 py-0.5 text-[11px] transition-colors",
						isSelected
							? "bg-accent text-accent-foreground"
							: "text-muted-foreground hover:bg-muted hover:text-foreground",
					)}
				>
					{nodeTitle(node, t)}
				</button>
				<span className="h-px flex-1 bg-border" />
				{siblings && siblings.length > 1 && (
					<BranchPill
						sessionId={session.sessionId}
						siblings={siblings}
						activeIndex={activeSiblingIndex ?? 0}
						disabled={mutationsDisabled}
					/>
				)}
			</div>
		);
	};

	const renderTurn = (row: ActiveTrajectoryRow) => {
		const { node, turnNumber, contextTokens, contextDelta, durationMs, siblings, activeSiblingIndex } = row;
		if (node.kind === "compaction" || node.kind === "branch_summary" || subagentResultHandles(node))
			return renderMilestone(row);

		const isSelected = selectedNodeId === node.id && !selectedStepId && !selectedToolCallId;
		const containsSelection = selectedNodeId === node.id;
		const isHighlighted = scrollHighlight === node.id;
		const isRunning = node.isActiveLeaf && session.status === "running";
		const hitRate = node.totalUsage ? cacheHitPercent(node.totalUsage) : undefined;
		const lowHit = isLowCacheHit(node.totalUsage, hitRate);
		const hasInner = node.llmCallCount > 0 || node.toolCallCount > 0;
		// Explicit per-node toggle always wins over global expand-all or active-leaf default.
		const isExpanded =
			hasInner &&
			(searching
				? (searchExpanded[node.id] ?? true)
				: (expandedNodeIds[node.id] ?? (expandCalls || Boolean(node.isActiveLeaf))));
		const toggleExpanded = () => {
			if (searching) {
				setSearchExpanded((prev) => ({ ...prev, [node.id]: !isExpanded }));
			} else {
				setNodeExpanded(node.id, !isExpanded);
			}
		};
		const continued = isContinuedTurn(node);
		const metaTitle = [
			node.toolCallCount > 0 ? t("inspector.toolsShort", { count: node.toolCallCount }) : null,
			contextTokens !== undefined
				? `${t("inspector.metaContext", { tokens: formatTokens(contextTokens) })}${contextDelta ? ` ${formatDelta(contextDelta)}` : ""}`
				: null,
			hitRate !== undefined ? t("inspector.metaCache", { percent: String(hitRate) }) : null,
			lowHit ? t("inspector.lowCacheHitHint") : null,
		]
			.filter(Boolean)
			.join(" · ");

		return (
			<div className="relative">
				<div
					className={cn(
						"group flex items-start gap-0.5 rounded-md py-1.5 pr-1.5 pl-1 transition-colors",
						isSelected
							? "bg-accent ring-1 ring-inset ring-primary/25"
							: containsSelection
								? "bg-muted/40"
								: isHighlighted
									? "bg-muted/70"
									: "hover:bg-muted/50",
					)}
				>
					{hasInner ? (
						<button
							type="button"
							onClick={toggleExpanded}
							aria-expanded={isExpanded}
							aria-label={isExpanded ? t("inspector.collapseCalls") : t("inspector.expandCalls")}
							title={isExpanded ? t("inspector.collapseCalls") : t("inspector.expandCalls")}
							className="mt-px flex size-[18px] shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-muted hover:text-foreground"
						>
							<ChevronRight className={cn("size-3.5 transition-transform", isExpanded && "rotate-90")} />
						</button>
					) : (
						<span className="size-[18px] shrink-0" />
					)}

					<button
						type="button"
						title={metaTitle || undefined}
						onClick={() => handleSelect(node.id)}
						className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
					>
						<span className="flex w-5 shrink-0 items-center justify-end gap-1 pt-px text-[11px] text-muted-foreground tabular-nums">
							{node.isActiveLeaf && (
								<span title={t("inspector.currentTurnHint")} className="size-1.5 shrink-0 rounded-full bg-primary" />
							)}
							<span>{turnNumber}</span>
						</span>
						<span className="min-w-0 flex-1">
							<span className="flex min-w-0 items-center gap-1.5">
								<span
									className={cn(
										"min-w-0 flex-1 truncate text-[13px] leading-5",
										continued ? "text-muted-foreground italic" : "text-foreground",
									)}
								>
									{continued && <span className="not-italic">↳ </span>}
									{nodeTitle(node, t)}
								</span>
								{isRunning && <Loader2 className="size-3 shrink-0 animate-spin text-primary" />}
								{!isRunning && (node.isError || node.aborted) && (
									<CircleAlert
										className={cn("size-3 shrink-0", node.isError ? "text-destructive" : "text-amber-500")}
									/>
								)}
								{node.label && (
									<span className="inline-flex max-w-24 shrink-0 items-center gap-0.5 rounded bg-primary/10 px-1 py-px text-[10.5px] text-primary">
										<Tag className="size-2.5 shrink-0" />
										<span className="truncate">{node.label}</span>
									</span>
								)}
								{lowHit && (
									<span
										aria-hidden="true"
										className={cn("size-1.5 shrink-0 rounded-full bg-amber-500", wide && "@2xl:hidden")}
									/>
								)}
								{durationMs !== undefined && durationMs > 0 && (
									<span
										className={cn("shrink-0 text-[11px] text-muted-foreground tabular-nums", wide && "@2xl:hidden")}
									>
										{formatDuration(durationMs)}
									</span>
								)}
							</span>
							{!wide && hasInner && (
								<span className="block truncate text-[10.5px] leading-4 text-muted-foreground/80 tabular-nums">
									{node.toolCallCount > 0
										? t("inspector.turnStepMeta", {
												calls: formatNumber(node.llmCallCount),
												tools: formatNumber(node.toolCallCount),
											})
										: t("inspector.turnStepMetaNoTools", {
												calls: formatNumber(node.llmCallCount),
											})}
								</span>
							)}
						</span>
					</button>

					{wide && (
						<div className="hidden shrink-0 items-center gap-3 pt-0.5 text-[12px] text-muted-foreground tabular-nums @2xl:flex">
							<span className="w-14 text-right">{node.toolCallCount > 0 ? node.toolCallCount : "—"}</span>
							<span className="w-16 text-right text-foreground/85">
								{contextTokens !== undefined ? formatTokens(contextTokens) : "—"}
							</span>
							<span className="w-16 text-right">
								{contextDelta !== undefined && contextDelta !== 0 ? formatDelta(contextDelta) : "—"}
							</span>
							<span
								className={cn("w-14 text-right", lowHit && "text-amber-600 dark:text-amber-400")}
								title={lowHit ? t("inspector.lowCacheHitHint") : undefined}
							>
								{hitRate !== undefined ? `${hitRate}%` : "—"}
							</span>
							<span className="w-16 text-right">
								{durationMs !== undefined && durationMs > 0 ? formatDuration(durationMs) : "—"}
							</span>
						</div>
					)}

					<div
						className={cn("flex shrink-0 items-center gap-0.5 pt-px", wide && "@2xl:w-20 @2xl:justify-end @2xl:pt-0")}
					>
						{node.isOnActivePath && (
							<button
								type="button"
								onClick={(e) => {
									e.stopPropagation();
									requestScrollChat(session.sessionId, node.entryIds, userOrdinalByNodeId.get(node.id));
								}}
								className={cn(
									"flex size-5 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
									isSelected ? "opacity-80" : "opacity-45",
								)}
								title={t("inspector.locateInChat")}
								aria-label={t("inspector.locateInChat")}
							>
								<LocateFixed className="size-3" />
							</button>
						)}
						{siblings && siblings.length > 1 && (
							<BranchPill
								sessionId={session.sessionId}
								siblings={siblings}
								activeIndex={activeSiblingIndex ?? 0}
								disabled={mutationsDisabled}
							/>
						)}
					</div>
				</div>

				{isExpanded && (
					<TurnRequests
						node={node}
						wide={wide}
						selectedStepId={containsSelection ? selectedStepId : undefined}
						selectedToolCallId={containsSelection ? selectedToolCallId : undefined}
						onSelectStep={(stepId) => handleSelect(node.id, stepId)}
					/>
				)}
			</div>
		);
	};

	const renderOutlineRow = (row: OutlineRow) => {
		const { node, depth, turnNumber, contextTokens } = row;
		const isSelected = selectedNodeId === node.id;
		const indent = Math.min(depth, 8) * 14;
		return (
			<button
				type="button"
				onClick={() => handleSelect(node.id)}
				style={{ paddingLeft: `${8 + indent}px` }}
				className={cn(
					"relative flex w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-[12.5px] transition-colors",
					isSelected ? "bg-accent" : "hover:bg-muted/50",
					!node.isOnActivePath && !isSelected && "text-muted-foreground",
				)}
			>
				{depth > 0 && (
					<span
						aria-hidden="true"
						style={{ left: `${indent - 2}px` }}
						className="absolute top-0 bottom-0 w-px bg-border"
					/>
				)}
				<span
					className={cn(
						"size-1.5 shrink-0 rounded-full",
						node.isActiveLeaf
							? "bg-primary ring-2 ring-primary/25"
							: node.isOnActivePath
								? "bg-primary/60"
								: "bg-muted-foreground/40",
					)}
				/>
				{turnNumber !== undefined && (
					<span className="w-5 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">{turnNumber}</span>
				)}
				<span className="min-w-0 flex-1 truncate">{nodeTitle(node, t)}</span>
				{node.label && (
					<span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-primary/10 px-1 py-px text-[10.5px] text-primary">
						<Tag className="size-2.5" />
						{node.label}
					</span>
				)}
				{contextTokens !== undefined && (
					<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{formatTokens(contextTokens)}</span>
				)}
			</button>
		);
	};

	return (
		<div className="@container flex min-h-0 flex-1 flex-col">
			<div className="flex items-center gap-1.5 px-3 pt-2 pb-1.5">
				<div className="relative min-w-0 flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "Escape" && query) {
								e.stopPropagation();
								setQuery("");
							}
						}}
						placeholder={t("inspector.filterPlaceholder")}
						aria-label={t("inspector.searchPlaceholder")}
						className="h-7 w-full rounded-md bg-muted/60 pr-6 pl-7 text-xs outline-none placeholder:text-muted-foreground focus:bg-muted focus-visible:ring-1 focus-visible:ring-ring"
					/>
					{query && (
						<button
							type="button"
							onClick={() => setQuery("")}
							className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
							aria-label={t("inspector.clearSearch")}
						>
							<X className="size-3" />
						</button>
					)}
				</div>
				<Segmented
					value={viewMode}
					onChange={setViewMode}
					options={[
						{ value: "trajectory", label: t("inspector.viewActive") },
						{ value: "outline", label: t("inspector.viewTree") },
					]}
				/>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("inspector.moreOptions")}
							title={t("inspector.moreOptions")}
						>
							<MoreHorizontal />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-52">
						<DropdownMenuCheckboxItem
							checked={expandCalls}
							disabled={viewMode !== "trajectory"}
							onCheckedChange={toggleExpandCalls}
						>
							{t("inspector.expandAllCalls")}
						</DropdownMenuCheckboxItem>
						<DropdownMenuCheckboxItem checked={syncWithChat} onCheckedChange={toggleSyncWithChat}>
							{t("inspector.syncScroll")}
						</DropdownMenuCheckboxItem>
					</DropdownMenuContent>
				</DropdownMenu>
				{!wide && (
					<Button
						variant="ghost"
						size="icon-xs"
						data-expand-main
						onClick={() => useSidePanel.getState().expandTab(session.sessionId, "tree")}
						title={t("tree.expandToMain")}
						aria-label={t("tree.expandToMain")}
					>
						<Maximize2 />
					</Button>
				)}
			</div>

			{wide && viewMode === "trajectory" && filteredActive.length > 0 && (
				<div className="hidden items-center gap-3 border-b px-4 pb-1.5 text-[11px] text-muted-foreground @2xl:flex">
					<span className="flex-1 pl-11">{t("inspector.colTurn")}</span>
					<span className="w-14 text-right">{t("inspector.colTools")}</span>
					<span className="w-16 text-right">{t("inspector.colContext")}</span>
					<span className="w-16 text-right">{t("inspector.colDelta")}</span>
					<span className="w-14 text-right">{t("inspector.colCache")}</span>
					<span className="w-16 text-right">{t("inspector.colTime")}</span>
					<span className="w-20" />
				</div>
			)}

			{rows.length === 0 ? (
				<div className="flex h-24 items-center justify-center text-center text-xs text-muted-foreground">
					{loading && !snapshot ? t("common.loading") : searching ? t("inspector.noMatches") : t("tree.empty")}
				</div>
			) : (
				<VList<ActiveTrajectoryRow | OutlineRow>
					ref={list}
					data={rows}
					className="min-h-0 flex-1"
					onResize={() => {
						const height = list.current?.viewportSize ?? 0;
						if (height === viewport.current) return;
						viewport.current = height;
						revealSelection();
					}}
					onScroll={(offset) => {
						const handle = list.current;
						if (!handle) return;
						const index = handle.findItemIndex(offset);
						const row = rows[index];
						if (row) rememberInspectorAnchor(session.sessionId, row.node.id, offset - handle.getItemOffset(index));
					}}
				>
					{(row, index) => (
						<div
							data-inspector-selection
							key={row.node.id}
							className={cn(wide ? "px-3" : "px-2", index === rows.length - 1 ? "pb-3" : "pb-px")}
						>
							{"depth" in row ? renderOutlineRow(row) : renderTurn(row)}
						</div>
					)}
				</VList>
			)}
			{!wide && !selectedNodeId && rows.length > 0 && (
				<div className="shrink-0 border-t px-3 py-1 text-[10.5px] text-muted-foreground/80">
					{t("inspector.listHint")}
				</div>
			)}
		</div>
	);
}
