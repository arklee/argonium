import type { SessionState } from "@argonium/shared";
import { ArrowLeft, Minimize2 } from "lucide-react";
import { memo, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SessionContextCard } from "@/components/inspector/SessionContextCard";
import { StepDetailDrawer } from "@/components/inspector/StepDetailDrawer";
import { TimelineOverview } from "@/components/inspector/TimelineOverview";
import { TrajectoryList } from "@/components/inspector/TrajectoryList";
import { Button } from "@/components/ui/button";
import { currentPage } from "@/gui/runtime/navigation";
import { formatNumber, formatTokens } from "@/lib/format";
import { buildActiveTrajectory, computeSessionTrajectoryStats } from "@/lib/trajectory";
import { cn } from "@/lib/utils";
import type { MainPaneProps } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { useInspectorResource, useTreeView } from "@/stores/tree-view";

/**
 * Only re-render the inspector when structural session fields change,
 * avoiding per-delta churn while streaming.
 */
function sameTreeSession(a: SessionState | undefined, b: SessionState | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.sessionId === b.sessionId &&
		a.status === b.status &&
		a.readOnly === b.readOnly &&
		a.compacting === b.compacting &&
		a.items.length === b.items.length &&
		a.contextUsage?.tokens === b.contextUsage?.tokens &&
		a.contextUsage?.contextWindow === b.contextUsage?.contextWindow
	);
}

function HorizontalResizeHandle({
	containerRef,
	ratio,
	onResize,
	onReset,
	label,
}: {
	containerRef: RefObject<HTMLDivElement | null>;
	ratio: number;
	onResize: (ratio: number) => void;
	onReset: () => void;
	label: string;
}) {
	const [pointer, setPointer] = useState<number | null>(null);
	const resizing = pointer !== null;
	useLayoutEffect(() => {
		if (!resizing) return;
		const body = document.body.style;
		const { cursor, userSelect } = body;
		body.cursor = "row-resize";
		body.userSelect = "none";
		return () => {
			body.cursor = cursor;
			body.userSelect = userSelect;
		};
	}, [resizing]);
	const update = (clientY: number) => {
		const rect = containerRef.current?.getBoundingClientRect();
		if (rect && rect.height > 0) onResize(1 - (clientY - rect.top) / rect.height);
	};

	return (
		<div className="relative z-10 shrink-0 border-t border-border">
			{/* biome-ignore lint/a11y/useSemanticElements: a focusable separator is the ARIA window splitter pattern. */}
			<div
				role="separator"
				aria-orientation="horizontal"
				aria-label={label}
				aria-valuemin={25}
				aria-valuemax={75}
				aria-valuenow={Math.round(ratio * 100)}
				tabIndex={0}
				title={label}
				onDoubleClick={onReset}
				onKeyDown={(event) => {
					if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
					event.preventDefault();
					onResize(ratio + (event.key === "ArrowUp" ? 0.05 : -0.05));
				}}
				onPointerDown={(event) => {
					if (resizing || event.button !== 0) return;
					event.preventDefault();
					event.currentTarget.setPointerCapture(event.pointerId);
					setPointer(event.pointerId);
				}}
				onPointerMove={(event) => {
					if (event.pointerId === pointer) update(event.clientY);
				}}
				onPointerUp={(event) => {
					if (event.pointerId !== pointer) return;
					update(event.clientY);
					setPointer(null);
				}}
				onPointerCancel={(event) => {
					if (event.pointerId === pointer) setPointer(null);
				}}
				onLostPointerCapture={(event) => {
					if (event.pointerId === pointer) setPointer(null);
				}}
				className="group/resize -my-1.5 flex h-3 w-full touch-none cursor-row-resize items-center justify-center outline-none"
			>
				<span
					className={cn(
						"h-1 w-8 rounded-full transition-colors",
						resizing
							? "bg-primary/70"
							: "bg-muted-foreground/25 group-hover/resize:bg-primary/60 group-focus-visible/resize:bg-primary/70",
					)}
				/>
			</div>
		</div>
	);
}

/** Side-panel tab entry for Session Insights (Context stats + vertical trajectory + step drawer). */
export function SessionInspectorTab(_props: { cwd: string }) {
	const { t } = useTranslation();
	const activeSessionId = useApp((s) => s.activeSessionId);
	const cached = useRef<SessionState | undefined>(undefined);
	const session = useApp((s) => {
		const next = s.activeSessionId ? s.sessionStates[s.activeSessionId] : undefined;
		if (!sameTreeSession(cached.current, next)) cached.current = next;
		return cached.current;
	});
	const expanded = useSidePanel((s) => currentPage(s.mainViews, activeSessionId)?.tab === "tree");

	const snapshot = useTreeView((s) => (session ? s.snapshots[session.sessionId] : undefined));
	const loading = useTreeView((s) => s.loading);
	const selectedNodeId = useTreeView((s) => s.selectedNodeId);
	const drawerRatio = useTreeView((s) => s.drawerRatio);
	const setDrawerRatio = useTreeView((s) => s.setDrawerRatio);
	const resetDrawerRatio = useTreeView((s) => s.resetDrawerRatio);
	const splitRef = useRef<HTMLDivElement>(null);
	useInspectorResource(expanded ? undefined : session?.sessionId, "tree");

	const stats = useMemo(() => computeSessionTrajectoryStats(snapshot), [snapshot]);

	if (!activeSessionId || !session) {
		return (
			<div className="flex flex-1 items-center justify-center p-4 text-center text-sm text-muted-foreground">
				{t("tree.empty")}
			</div>
		);
	}

	if (expanded) {
		return <StepDetailDrawer key={session.sessionId} session={session} snapshot={snapshot} mode="sidebar" />;
	}

	const hasSelection = Boolean(selectedNodeId && snapshot?.nodes.some((n) => n.id === selectedNodeId));

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
			<SessionContextCard session={session} stats={stats} />
			{/* Reserve both pane minima plus the border; the breakdown gives up space first. */}
			<div ref={splitRef} className={cn("flex flex-1 flex-col", hasSelection ? "min-h-[281px]" : "min-h-[120px]")}>
				{/* The detail opens under the list instead of replacing it, so the list keeps its place and context. */}
				<div
					style={hasSelection ? { flex: `${Math.max(0.25, 1 - drawerRatio)} 1 0%` } : undefined}
					className={cn("flex flex-col", hasSelection ? "min-h-[120px]" : "min-h-0 flex-1")}
				>
					<TrajectoryList key={session.sessionId} session={session} snapshot={snapshot} loading={loading} />
				</div>
				{hasSelection && (
					<>
						<HorizontalResizeHandle
							containerRef={splitRef}
							ratio={drawerRatio}
							onResize={setDrawerRatio}
							onReset={resetDrawerRatio}
							label={t("inspector.resizeDetail")}
						/>
						<div style={{ flex: `${drawerRatio} 1 0%` }} className="flex min-h-[160px] flex-col">
							<StepDetailDrawer key={session.sessionId} session={session} snapshot={snapshot} mode="drawer" />
						</div>
					</>
				)}
			</div>
		</div>
	);
}

/** Expanded main-pane trajectory developer view (Timeline overview + wide table). */
export const SessionInspectorMainView = memo(
	function SessionInspectorMainView({ session, back, restore }: MainPaneProps) {
		const { t } = useTranslation();
		const snapshot = useTreeView((s) => s.snapshots[session.sessionId]);
		const loading = useTreeView((s) => s.loading);
		useInspectorResource(session.sessionId, "tree");

		const activeRows = useMemo(() => buildActiveTrajectory(snapshot), [snapshot]);
		const stats = useMemo(() => computeSessionTrajectoryStats(snapshot), [snapshot]);

		return (
			<div className="flex min-h-0 flex-1 flex-col bg-background">
				<div className="flex items-center justify-between gap-3 border-b px-4 py-2">
					<Button variant="ghost" size="icon-xs" aria-label={t("common.back")} title={t("common.back")} onClick={back}>
						<ArrowLeft />
					</Button>
					<div className="flex min-w-0 flex-1 items-center gap-3 truncate whitespace-nowrap text-xs">
						<span className="font-semibold">{t("sidePanel.inspector")}</span>
						<span className="font-mono text-[11px] text-muted-foreground tabular-nums">
							{t("inspector.activityValue", {
								turns: formatNumber(stats.turnCount),
								calls: formatNumber(stats.llmCallCount),
								tools: formatNumber(stats.toolCallCount),
							})}
						</span>
						{session.contextUsage && (
							<span className="font-mono text-[11px] text-muted-foreground tabular-nums">
								· {session.contextUsage.tokens === null ? "—" : formatTokens(session.contextUsage.tokens)} /{" "}
								{formatTokens(session.contextUsage.contextWindow)}
							</span>
						)}
					</div>
					<Button variant="outline" size="xs" className="h-7 gap-1.5 text-xs" onClick={restore}>
						<Minimize2 className="size-3.5" />
						<span>{t("tree.restoreToPanel")}</span>
					</Button>
				</div>
				<TimelineOverview sessionId={session.sessionId} rows={activeRows} />
				<TrajectoryList session={session} snapshot={snapshot} loading={loading} wide />
			</div>
		);
	},
	(a, b) => a.back === b.back && a.restore === b.restore && sameTreeSession(a.session, b.session),
);
