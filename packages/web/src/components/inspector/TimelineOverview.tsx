import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { formatDuration } from "@/lib/format";
import { type ActiveTrajectoryRow, buildTimelineSpans, type TimelineSpan } from "@/lib/trajectory";
import { cn } from "@/lib/utils";
import { useSidePanel } from "@/stores/side-panel";
import { useTreeView } from "@/stores/tree-view";

/**
 * Compact horizontal duration overview bar shown at the top of the expanded wide view.
 */
export function TimelineOverview({ sessionId, rows }: { sessionId: string; rows: readonly ActiveTrajectoryRow[] }) {
	const { t } = useTranslation();
	const selectedNodeId = useTreeView((s) => s.selectedNodeId);
	const selectedStepId = useTreeView((s) => s.selectedStepId);
	const selectedToolCallId = useTreeView((s) => s.selectedToolCallId);
	const selectNode = useTreeView((s) => s.selectNode);
	const requestFocusNode = useTreeView((s) => s.requestFocusNode);

	const spans = useMemo(() => buildTimelineSpans(rows), [rows]);
	const totalMs = useMemo(() => spans.reduce((acc, span) => acc + span.durationMs, 0), [spans]);

	if (spans.length === 0 || totalMs <= 0) return null;

	const handleSelect = (span: TimelineSpan) => {
		selectNode(span.nodeId, span.stepId, span.toolCallId);
		requestFocusNode(sessionId, span.nodeId);
		useSidePanel.getState().show("tree");
	};

	return (
		<div className="border-b bg-muted/10 px-4 py-2">
			<div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
				<div className="flex items-center gap-3">
					<span className="font-medium text-foreground">{t("inspector.timelineOverview")}</span>
					<span className="inline-flex items-center gap-1">
						<span className="size-2 rounded-xs bg-primary/80" />
						{t("tree.stepKind.llmCall")}
					</span>
					<span className="inline-flex items-center gap-1">
						<span className="size-2 rounded-xs bg-amber-500/80" />
						{t("inspector.tool")}
					</span>
				</div>
				<span className="font-mono tabular-nums">{formatDuration(totalMs)}</span>
			</div>
			<div
				data-inspector-selection
				className="flex h-3 w-full items-stretch gap-px overflow-hidden rounded bg-muted/50 p-0.5"
			>
				{spans.map((span) => {
					const widthPct = Math.max(0.6, (span.durationMs / totalMs) * 100);
					const isSelected =
						span.nodeId === selectedNodeId &&
						((span.toolCallId && span.toolCallId === selectedToolCallId) ||
							(!span.toolCallId && span.stepId === selectedStepId));
					return (
						<button
							key={span.id}
							type="button"
							onClick={() => handleSelect(span)}
							style={{ width: `${widthPct}%` }}
							title={`${
								span.kind === "llm"
									? t("inspector.requestN", { index: span.requestIndex ?? 1 })
									: (span.label ?? t("inspector.tool"))
							} · ${formatDuration(span.durationMs)}`}
							className={cn(
								"h-full min-w-[2px] rounded-[2px] transition-opacity hover:opacity-100",
								span.isError ? "bg-destructive/85" : span.kind === "llm" ? "bg-primary/75" : "bg-amber-500/75",
								isSelected ? "opacity-100 ring-1 ring-foreground" : "opacity-80",
							)}
						/>
					);
				})}
			</div>
		</div>
	);
}
