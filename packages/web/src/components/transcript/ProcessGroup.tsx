import { ChevronRight, Layers2, TriangleAlert } from "lucide-react";
import { memo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ThinkingBlock } from "@/components/ThinkingBlock";
import { callState, ToolCallCard, ToolWaitLabel } from "@/components/ToolCallCard";
import { usePhrase } from "@/components/ToolSummary";
import { setItemOpen, useItemOpen } from "@/lib/transcript/disclosure";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import { useToolLevel } from "@/lib/transcript/tool-level";
import { actionTitle } from "@/lib/transcript/tool-title";
import type { CallRef, Group, Step, Tools } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { showExecution } from "@/stores/execution";

export function sameTools(a: Tools, b: Tools) {
	if (a === b) return true;
	const keys = Object.keys(b);
	return keys.length === Object.keys(a).length && keys.every((id) => a[id] === b[id]);
}
function sameCall(a: CallRef, b: CallRef) {
	return (
		a.toolCallId === b.toolCallId &&
		a.name === b.name &&
		a.source === b.source &&
		a.args === b.args &&
		a.argsText === b.argsText &&
		a.display === b.display
	);
}
function sameStep(a: Step, b: Step | undefined) {
	if (!b || a.key !== b.key || a.type !== b.type) return false;
	if (a.type === "thought" || b.type === "thought")
		return a.type === "thought" && b.type === "thought" && a.text === b.text && a.streaming === b.streaming;
	return sameCall(a.call, b.call);
}

const Action = memo(
	ToolCallCard,
	(a, b) =>
		sameCall(a.call, b.call) &&
		a.tool === b.tool &&
		a.cwd === b.cwd &&
		a.awaitingApproval === b.awaitingApproval &&
		a.container === b.container,
);
interface Props {
	usePanel?: boolean;
	group: Group;
	tools: Tools;
	pending: ReadonlySet<string>;
	cwd?: string;
	onToggle: (key: string) => void;
}

/** One disclosure between visible replies. The evidence is only mounted while it is being read. */
function Activity({ usePanel, group, tools, pending, onToggle, cwd }: Props) {
	const { t } = useTranslation();
	const phrase = usePhrase();
	const id = useTranscriptSessionId();
	const level = useToolLevel();
	const [expanded, setOpen] = useItemOpen(`group:${group.key}`, level !== "compact");
	const root = useRef<HTMLDivElement>(null);
	const operations = group.steps.flatMap((s) => (s.type === "thought" ? [] : [s]));
	const target =
		usePanel && level === "compact" && id && operations[0] ? { id, callId: operations[0].call.toolCallId } : undefined;
	const open = !target && expanded;
	const failed = operations.filter(({ call }) => ["error", "blocked"].includes(callState(tools[call.toolCallId])));
	const approval = operations.find(({ call }) => pending.has(call.toolCallId));
	const waiting = operations
		.map(({ call }) => tools[call.toolCallId]?.waitingNamespaces)
		.find((names) => names?.length);
	const calls = operations.filter(
		(s) =>
			s.type === "call" &&
			(s.call.display.kind !== "script" ||
				!["pending", "running"].includes(tools[s.call.toolCallId]?.status ?? "pending")),
	).length;
	const running = group.live || operations.some(({ call }) => tools[call.toolCallId]?.process?.status === "running");
	const single = calls === 1 ? operations.find((s) => s.type === "call")?.call : undefined;
	const purpose = single && actionTitle(single.display, single.args, single.name, t, Boolean(approval));
	const summary = purpose || phrase(group.summary.counts) || (operations.length ? t("tools.preferences") : undefined);
	const toggle = () => {
		if (target) return showExecution(target.id, target.callId);
		onToggle(group.key);
		setOpen(!open);
	};
	const revealFailure = () => {
		if (target && failed[0]) return showExecution(target.id, failed[0].call.toolCallId, true);
		onToggle(group.key);
		setOpen(true);
		for (const { call } of failed) setItemOpen(id, `call:${call.toolCallId}`, true);
		requestAnimationFrame(() =>
			root.current?.querySelector<HTMLElement>("[data-failed]")?.scrollIntoView({ block: "nearest" }),
		);
	};
	return (
		<div data-activity="" className="text-[13px]" ref={root}>
			<div className="flex min-h-8 items-center gap-2">
				<button
					type="button"
					aria-expanded={target ? undefined : open}
					title={target ? t("execution.open") : undefined}
					onClick={toggle}
					className="-ml-1.5 flex min-h-8 min-w-0 items-center gap-2 rounded-lg px-1.5 text-left text-muted-foreground hover:bg-muted/65 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>
					<Layers2 className={cn("size-4 shrink-0 text-primary", running && "motion-safe:animate-pulse")} />
					{approval ? (
						<span className="text-amber-700 dark:text-amber-400">{t("tools.waitingApproval")}</span>
					) : waiting ? (
						<ToolWaitLabel names={waiting} />
					) : (
						<>
							<span className="truncate">{summary || (running ? t("chat.working") : t("chat.thought"))}</span>
							{calls > 0 && (
								<span className="shrink-0 text-xs tabular-nums">· {t("tools.calls", { count: calls })}</span>
							)}
						</>
					)}
					{(!target || !failed.length) && (
						<ChevronRight className={cn("size-3.5 shrink-0 motion-safe:transition-transform", open && "rotate-90")} />
					)}
				</button>
				{failed.length > 0 && (
					<button
						type="button"
						onClick={revealFailure}
						className="flex shrink-0 items-center gap-1 rounded px-1 py-1 font-medium text-destructive hover:bg-destructive/5"
					>
						<TriangleAlert className="size-3.5" />
						{t("tools.failures", { count: failed.length })}
						{target && <ChevronRight className="size-3.5 text-muted-foreground" />}
					</button>
				)}
			</div>
			{open && (
				<div className="my-1 ml-1.5 space-y-0.5 border-l border-primary/25 pl-4">
					{group.steps.map((step) =>
						step.type === "thought" ? (
							<ThinkingBlock key={step.key} id={step.key} text={step.text} streaming={step.streaming} />
						) : (
							<Action
								key={step.key}
								call={step.call}
								cwd={cwd}
								container={step.type === "script"}
								tool={tools[step.call.toolCallId]}
								awaitingApproval={pending.has(step.call.toolCallId)}
							/>
						),
					)}
				</div>
			)}
		</div>
	);
}

export const ProcessGroup = memo(
	Activity,
	(a, b) =>
		a.usePanel === b.usePanel &&
		a.pending === b.pending &&
		a.cwd === b.cwd &&
		a.onToggle === b.onToggle &&
		a.group.live === b.group.live &&
		a.group.steps.length === b.group.steps.length &&
		a.group.steps.every((s, i) => sameStep(s, b.group.steps[i])) &&
		sameTools(a.tools, b.tools),
);
