import type { SessionState, SessionTreeSummary } from "@argonium/shared";
import {
	ArrowLeft,
	Brain,
	ChevronRight,
	CircleAlert,
	Code2,
	CopyPlus,
	GitBranch,
	LocateFixed,
	MessageSquare,
	MoreHorizontal,
	Pencil,
	Play,
	Tag,
	Wrench,
	X,
} from "lucide-react";
import { Fragment, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { nodeTitle, requestSummary, toolCallTitle } from "@/components/inspector/labels";
import { SessionContextCard } from "@/components/inspector/SessionContextCard";
import { LlmCallDetail, stepKindLabel, ToolCallDetail, UsageSummaryGrid } from "@/components/SessionTreeDetails";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { currentPage } from "@/gui/runtime/navigation";
import { formatDuration, relativeTime } from "@/lib/format";
import { buildActiveTrajectory, buildOutlineRows, computeSessionTrajectoryStats, latestLeafOf } from "@/lib/trajectory";
import { computePathStats, nodeContextTokens } from "@/lib/tree-stats";
import { buildTurnTimeline, findToolCall } from "@/lib/tree-steps";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { useTreeView } from "@/stores/tree-view";

interface Crumb {
	key: string;
	label: string;
	onClick?: () => void;
	mono?: boolean;
	/** Takes the leftover width and truncates first (the long turn title); other crumbs keep their size. */
	flexible?: boolean;
}

function Breadcrumb({ crumbs }: { crumbs: Crumb[] }) {
	return (
		<nav className="flex min-w-0 flex-1 items-center gap-0.5 text-xs">
			{crumbs.map((crumb, i) => {
				const last = i === crumbs.length - 1;
				return (
					<Fragment key={crumb.key}>
						{i > 0 && <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" />}
						{last || !crumb.onClick ? (
							<span
								className={cn(
									"truncate px-1 py-0.5",
									crumb.flexible ? "min-w-0" : "max-w-[40%] shrink-0",
									last ? "font-medium text-foreground" : "text-muted-foreground",
									crumb.mono && "font-mono text-[11.5px]",
								)}
								title={crumb.label}
							>
								{crumb.label}
							</span>
						) : (
							<button
								type="button"
								onClick={crumb.onClick}
								title={crumb.label}
								className={cn(
									"truncate rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
									crumb.flexible ? "min-w-0" : "shrink-0",
									crumb.mono && "font-mono text-[11.5px]",
								)}
							>
								{crumb.label}
							</button>
						)}
					</Fragment>
				);
			})}
		</nav>
	);
}

/**
 * Detail of the selected turn, request or tool call.
 * - `mode="drawer"`: opens below the list inside the side panel; the breadcrumb or back button leads back up.
 * - `mode="sidebar"`: the side panel next to the expanded trajectory in the main area.
 * Esc goes up one level.
 */
export function StepDetailDrawer({
	session,
	snapshot,
	mode,
}: {
	session: SessionState;
	snapshot: SessionTreeSummary | undefined;
	mode: "drawer" | "sidebar";
}) {
	const { t } = useTranslation();
	const selectedNodeId = useTreeView((s) => s.selectedNodeId);
	const selectedStepId = useTreeView((s) => s.selectedStepId);
	const selectedToolCallId = useTreeView((s) => s.selectedToolCallId);
	const selectNode = useTreeView((s) => s.selectNode);
	const clearSelection = useTreeView((s) => s.clearSelection);
	const loadTree = useTreeView((s) => s.loadTree);
	const requestScrollChat = useTreeView((s) => s.requestScrollChat);
	const mainPage = useSidePanel((s) => currentPage(s.mainViews, session.sessionId));
	const navigateSessionTree = useApp((s) => s.navigateSessionTree);
	const setTreeEntryLabel = useApp((s) => s.setTreeEntryLabel);
	const cloneBranch = useApp((s) => s.cloneBranch);

	const labelDraft = useTreeView((s) => s.labelDraft);
	const [focusLabel, setFocusLabel] = useState(false);
	const [busy, setBusy] = useState(false);
	const [confirmContinue, setConfirmContinue] = useState(false);
	const containerRef = useRef<HTMLElement>(null);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const summary = useMemo(
		() => (snapshot && selectedNodeId ? snapshot.nodes.find((n) => n.id === selectedNodeId) : undefined),
		[snapshot, selectedNodeId],
	);
	const selectedNode = useTreeView((s) => s.details[session.sessionId]?.find((n) => n.id === selectedNodeId));
	const loadDetail = useTreeView((s) => s.loadDetail);
	const failed = useTreeView((s) => s.detailFailed);
	const open = useSidePanel((s) => s.open);
	useEffect(() => {
		if (open && summary && !failed) void loadDetail(session.sessionId, summary.id);
	}, [session.sessionId, summary, loadDetail, failed, open]);
	const selectedStep = useMemo(
		() => (selectedNode && selectedStepId ? selectedNode.steps.find((s) => s.entryId === selectedStepId) : undefined),
		[selectedNode, selectedStepId],
	);
	const turnTimeline = useMemo(() => (selectedNode ? buildTurnTimeline(selectedNode.steps) : []), [selectedNode]);
	const selectedToolCall = useMemo(
		() =>
			selectedNode && selectedToolCallId
				? findToolCall(selectedNode.steps, { toolCallId: selectedToolCallId })
				: undefined,
		[selectedNode, selectedToolCallId],
	);
	const turnNumbers = useMemo(
		() => new Map(buildOutlineRows(snapshot).map((row) => [row.node.id, row.turnNumber])),
		[snapshot],
	);
	const activeRows = useMemo(() => buildActiveTrajectory(snapshot), [snapshot]);
	const turnSteps = useMemo(
		() => turnTimeline.filter((item) => item.type === "llm" || item.step.kind !== "user"),
		[turnTimeline],
	);
	const userOrdinal = useMemo(() => {
		if (!selectedNode) return undefined;
		let ordinal = 0;
		for (const row of activeRows) {
			if (row.node.id === selectedNode.id) return row.node.userEntryId ? ordinal : undefined;
			if (row.node.userEntryId) ordinal += 1;
		}
		return undefined;
	}, [activeRows, selectedNode]);
	const sessionStats = useMemo(() => computeSessionTrajectoryStats(snapshot), [snapshot]);
	const pathStats = useMemo(
		() => (snapshot && selectedNode ? computePathStats(snapshot, selectedNode.id) : undefined),
		[snapshot, selectedNode],
	);

	// The request a step or tool call belongs to, numbered within the turn.
	const requestStepId =
		selectedToolCall?.llmStep.entryId ?? (selectedStep?.kind === "llm_call" ? selectedStep.entryId : undefined);
	const requestIndex = useMemo(() => {
		if (!requestStepId) return undefined;
		const llmItems = turnTimeline.filter((item) => item.type === "llm");
		const index = llmItems.findIndex((item) => item.step.entryId === requestStepId);
		return index >= 0 ? index + 1 : undefined;
	}, [turnTimeline, requestStepId]);
	const selectedLlmCalls = useMemo(() => {
		if (selectedStep?.kind !== "llm_call") return [];
		const item = turnTimeline.find((entry) => entry.type === "llm" && entry.step.entryId === selectedStep.entryId);
		return item?.type === "llm" ? item.calls : [];
	}, [selectedStep, turnTimeline]);

	const selectionKey = `${selectedNodeId ?? ""}\0${selectedStepId ?? ""}\0${selectedToolCallId ?? ""}`;

	// Esc should work after picking a row. A restored selection or a slow detail must not steal focus.
	// biome-ignore lint/correctness/useExhaustiveDependencies: refocus whenever the selection changes.
	useEffect(() => {
		const el = containerRef.current;
		if (el && document.activeElement?.matches("[data-inspector-selection] button")) el.focus({ preventScroll: true });
	}, [selectionKey, selectedNode]);

	if (!selectedNode && summary)
		return (
			<div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
				{failed ? (
					<button type="button" onClick={() => void loadDetail(session.sessionId, summary.id)}>
						{t("common.retry")}
					</button>
				) : (
					t("common.loading")
				)}
				<Button variant="ghost" size="icon-xs" aria-label={t("common.close")} onClick={clearSelection}>
					<X />
				</Button>
			</div>
		);
	if (!selectedNode) {
		if (mode !== "sidebar") return null;
		return (
			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				<SessionContextCard session={session} stats={sessionStats} defaultBreakdownOpen />
				<div className="flex flex-1 flex-col items-center justify-center gap-1 p-6 text-center text-xs text-muted-foreground">
					<p className="font-medium text-foreground/80">{t("inspector.selectStepPrompt")}</p>
					<p>{t("inspector.selectStepHint")}</p>
				</div>
			</div>
		);
	}

	const node = selectedNode;
	const atTurnLevel = !selectedStep && !selectedToolCall;
	const turnNumber = turnNumbers.get(node.id);
	const isRunning = session.status === "running" || session.compacting;
	const mutationsDisabled = session.readOnly || isRunning || busy;
	const activeIndex = activeRows.findIndex((row) => row.node.id === node.id);
	const laterTurns =
		activeIndex >= 0 ? activeRows.slice(activeIndex + 1).filter((row) => row.node.kind === "turn").length : 0;

	const goUp = () => {
		if (selectedToolCall) selectNode(node.id, selectedToolCall.llmStep.entryId);
		else if (selectedStep) selectNode(node.id);
		else clearSelection();
	};

	const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
		if (e.key !== "Escape" || e.nativeEvent.isComposing || confirmContinue) return;
		e.stopPropagation();
		goUp();
	};

	const leaveExpandedView = () => {
		if (
			mounted.current &&
			mainPage?.tab === "tree" &&
			currentPage(useSidePanel.getState().mainViews, session.sessionId) === mainPage
		)
			useSidePanel.getState().returnToChat(session.sessionId, session.cwd);
	};

	const navigate = async (targetId: string) => {
		if (mutationsDisabled) return;
		setBusy(true);
		try {
			const res = await navigateSessionTree(session.sessionId, { targetId });
			if (res && !res.cancelled) {
				await loadTree(session.sessionId);
				leaveExpandedView();
			}
		} finally {
			setBusy(false);
		}
	};

	const byId = new Map(snapshot?.nodes.map((n) => [n.id, n]) ?? []);
	const switchToBranch = () => void navigate(latestLeafOf(byId, node.id));
	const continueFromHere = () => {
		if (node.isOnActivePath && laterTurns > 0) setConfirmContinue(true);
		else void navigate(node.tailEntryId);
	};
	const editAndResend = () => {
		if (node.userEntryId) void navigate(node.userEntryId);
	};
	const clone = async () => {
		if (busy) return;
		setBusy(true);
		try {
			await cloneBranch(session.sessionId, node.tailEntryId);
			leaveExpandedView();
		} finally {
			setBusy(false);
		}
	};
	const entryId = selectedStep?.entryId ?? node.headEntryId;
	const setLabelDraft = (text?: string) =>
		useTreeView.setState({ labelDraft: text === undefined ? undefined : { entryId, text } });
	const saveLabel = async () => {
		if (mutationsDisabled || labelDraft?.entryId !== entryId) return;
		setBusy(true);
		try {
			const ok = await setTreeEntryLabel(session.sessionId, entryId, labelDraft.text.trim() || undefined);
			if (ok) {
				if (useTreeView.getState().labelDraft === labelDraft) setLabelDraft();
				await loadTree(session.sessionId);
			}
		} finally {
			setBusy(false);
		}
	};

	const crumbs: Crumb[] = [];
	crumbs.push({
		key: "turn",
		label: turnNumber !== undefined ? `${turnNumber}  ${nodeTitle(node, t)}` : nodeTitle(node, t),
		onClick: () => selectNode(node.id),
		flexible: true,
	});
	if (requestStepId && requestIndex !== undefined) {
		crumbs.push({
			key: "request",
			label: t("inspector.requestN", { index: requestIndex }),
			onClick: () => selectNode(node.id, requestStepId),
		});
	} else if (selectedStep) {
		crumbs.push({ key: "step", label: stepKindLabel(selectedStep.kind, t) });
	}
	if (selectedToolCall) crumbs.push({ key: "tool", label: toolCallTitle(selectedToolCall).title, mono: true });

	const contextTokens = nodeContextTokens(node);
	const contextDelta =
		contextTokens !== undefined && pathStats?.previousContextTokens !== undefined
			? contextTokens - pathStats.previousContextTokens
			: undefined;
	const canNavigate = !session.readOnly;

	return (
		<section
			ref={containerRef}
			aria-label={t("sidePanel.inspector")}
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="flex min-h-0 flex-1 flex-col bg-background outline-none"
		>
			<div className="flex items-center gap-1 border-b px-2 py-1.5">
				{!atTurnLevel && (
					<Button
						variant="ghost"
						size="icon-xs"
						onClick={goUp}
						aria-label={t("inspector.backUp")}
						title={t("inspector.backUp")}
					>
						<ArrowLeft />
					</Button>
				)}
				<Breadcrumb crumbs={crumbs} />
				<Button
					variant="ghost"
					size="icon-xs"
					onClick={clearSelection}
					aria-label={t("inspector.closeDetail")}
					title={t("inspector.closeDetail")}
				>
					<X />
				</Button>
			</div>

			{atTurnLevel && (
				<div className="flex items-center gap-1.5 px-3 pt-2.5">
					<span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground tabular-nums">
						{[node.timestamp > 0 ? relativeTime(node.timestamp) : undefined, node.model].filter(Boolean).join(" · ")}
					</span>
					{node.isOnActivePath ? (
						<Button
							variant="outline"
							size="xs"
							className="h-6 gap-1 px-2 text-[11px]"
							onClick={() => requestScrollChat(session.sessionId, node.entryIds, userOrdinal)}
						>
							<LocateFixed className="size-3" />
							{t("inspector.locateInChat")}
						</Button>
					) : (
						canNavigate && (
							<Button
								variant="outline"
								size="xs"
								className="h-6 gap-1 px-2 text-[11px]"
								disabled={mutationsDisabled}
								onClick={switchToBranch}
							>
								<Play className="size-3" />
								{t("inspector.actions.switchToBranch")}
							</Button>
						)
					)}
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
							{canNavigate && !node.isActiveLeaf && (
								<DropdownMenuItem disabled={mutationsDisabled} onSelect={continueFromHere}>
									<GitBranch />
									{t("inspector.actions.continueFromHere")}
								</DropdownMenuItem>
							)}
							{canNavigate && node.userEntryId && (
								<DropdownMenuItem disabled={mutationsDisabled} onSelect={editAndResend}>
									<Pencil />
									{t("inspector.actions.editAndResend")}
								</DropdownMenuItem>
							)}
							{canNavigate && (
								<DropdownMenuItem
									disabled={mutationsDisabled}
									onSelect={() => {
										setFocusLabel(true);
										setLabelDraft(node.label ?? "");
									}}
								>
									<Tag />
									{node.label ? t("inspector.actions.editLabel") : t("inspector.actions.addLabel")}
								</DropdownMenuItem>
							)}
							{canNavigate && <DropdownMenuSeparator />}
							<DropdownMenuItem disabled={busy} onSelect={() => void clone()}>
								<CopyPlus />
								{t("inspector.actions.cloneToNew")}
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			)}

			{labelDraft?.entryId === entryId && (
				<div className="flex items-center gap-1.5 px-3 pt-2">
					<Input
						value={labelDraft.text}
						onChange={(e) => setLabelDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "Enter") void saveLabel();
							if (e.key === "Escape") {
								e.stopPropagation();
								setLabelDraft();
							}
						}}
						placeholder={t("tree.labelPlaceholder")}
						className="h-7 text-xs"
						autoFocus={focusLabel}
					/>
					<Button size="xs" disabled={mutationsDisabled} onClick={() => void saveLabel()}>
						{t("common.save")}
					</Button>
				</div>
			)}

			<div className="min-h-0 flex-1 overflow-y-auto px-3 pt-2.5 pb-4">
				{selectedToolCall ? (
					<ToolCallDetail paired={selectedToolCall} />
				) : selectedStep?.kind === "llm_call" ? (
					<LlmCallDetail
						key={selectedStep.entryId}
						sessionId={session.sessionId}
						step={selectedStep}
						calls={selectedLlmCalls}
						onSelectToolCall={(paired) => selectNode(node.id, selectedStep.entryId, paired.call.id)}
					/>
				) : selectedStep ? (
					<div className="space-y-2 text-xs">
						{selectedStep.timestamp > 0 && (
							<p className="text-[11px] text-muted-foreground tabular-nums">{relativeTime(selectedStep.timestamp)}</p>
						)}
						<div className="rounded-lg bg-muted/40 p-2.5 whitespace-pre-wrap break-words text-xs leading-relaxed">
							{selectedStep.fullText ?? selectedStep.preview}
						</div>
					</div>
				) : (
					<div className="space-y-3">
						<UsageSummaryGrid
							usage={node.totalUsage}
							contextTokens={contextTokens}
							contextDelta={contextDelta}
							llmCallCount={node.llmCallCount}
							toolCallCount={node.toolCallCount}
						/>
						{turnSteps.length > 0 && (
							<section className="space-y-1">
								<h3 className="text-[11.5px] font-medium text-muted-foreground">
									{t("inspector.turnSteps", { count: turnSteps.length })}
								</h3>
								<div className="divide-y overflow-hidden rounded-lg bg-muted/30">
									{turnSteps.map((item) => {
										if (item.type === "step") {
											return (
												<button
													key={item.step.entryId}
													type="button"
													onClick={() => selectNode(node.id, item.step.entryId)}
													className="flex w-full items-center gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/60"
												>
													<Wrench className="size-3 shrink-0 text-muted-foreground" />
													<span className="min-w-0 flex-1 truncate text-muted-foreground">
														{item.step.preview || t("tree.stepKind.custom")}
													</span>
													<ChevronRight className="size-3 shrink-0 text-muted-foreground/60" />
												</button>
											);
										}
										const { step, calls } = item;
										const summary = requestSummary(calls);
										const text = step.fullText ? step.preview : undefined;
										const Icon =
											step.isError || step.aborted
												? CircleAlert
												: text
													? MessageSquare
													: summary.script
														? Code2
														: calls.length > 0
															? Wrench
															: Brain;
										return (
											<button
												key={step.entryId}
												type="button"
												onClick={() => selectNode(node.id, step.entryId)}
												className="flex w-full items-center gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/60"
											>
												<Icon
													className={cn(
														"size-3 shrink-0",
														step.isError
															? "text-destructive"
															: step.aborted
																? "text-amber-500"
																: "text-muted-foreground",
													)}
												/>
												<span className="min-w-0 flex-1 truncate">
													{text ? (
														<span className="text-foreground/90">{text}</span>
													) : summary.tools ? (
														<span className="font-mono text-[11px] text-foreground/90">
															{summary.tools}
															{summary.args ? ` ${summary.args}` : ""}
														</span>
													) : (
														<span className="text-muted-foreground italic">{step.preview}</span>
													)}
												</span>
												{step.durationMs !== undefined && step.durationMs > 0 && (
													<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
														{formatDuration(step.durationMs)}
													</span>
												)}
												<ChevronRight className="size-3 shrink-0 text-muted-foreground/60" />
											</button>
										);
									})}
								</div>
							</section>
						)}
					</div>
				)}
			</div>

			<Dialog open={confirmContinue} onOpenChange={setConfirmContinue}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>
							{turnNumber !== undefined
								? t("inspector.confirmContinue.title", { index: turnNumber })
								: t("inspector.actions.continueFromHere")}
						</DialogTitle>
						<DialogDescription>{t("inspector.confirmContinue.description", { count: laterTurns })}</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setConfirmContinue(false)}>
							{t("common.cancel")}
						</Button>
						<Button
							onClick={() => {
								setConfirmContinue(false);
								void navigate(node.tailEntryId);
							}}
						>
							{t("inspector.actions.continueFromHere")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</section>
	);
}
