import { Stack } from "@openai/apps-sdk-ui/components/Icon";
import { ChevronRight } from "lucide-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Collapse } from "@/components/Collapse";
import { ThinkingBlock } from "@/components/ThinkingBlock";
import { callState, ToolCallCard, ToolWaitLabel } from "@/components/ToolCallCard";
import { usePhrase } from "@/components/ToolSummary";
import { setItemOpen, useItemOpen } from "@/lib/transcript/disclosure";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import { useToolLevel } from "@/lib/transcript/tool-level";
import { actionTitle } from "@/lib/transcript/tool-title";
import type { CallRef, Group, Step, Tools } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { PROCESS_ROW, PROCESS_ROW_HOVER } from "./row";

export function sameTools(a: Tools, b: Tools) {
	if (a === b) return true;
	const keys = Object.keys(b);
	return keys.length === Object.keys(a).length && keys.every((id) => a[id] === b[id]);
}
function sameCall(a: CallRef, b: CallRef) {
	return (
		a.toolCallId === b.toolCallId &&
		a.completion === b.completion &&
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
	group: Group;
	tools: Tools;
	pending: ReadonlySet<string>;
	cwd?: string;
	onToggle: (key: string, afterFold?: (row: HTMLElement) => void) => void;
}

/** One disclosure between visible replies. The evidence is only mounted while it is being read. */
function Activity({ group, tools, pending, onToggle, cwd }: Props) {
	const { t } = useTranslation();
	const phrase = usePhrase();
	const id = useTranscriptSessionId();
	const level = useToolLevel();
	const [open, setOpen] = useItemOpen(`group:${group.key}`, level !== "compact");
	const operations = group.steps.flatMap((s) => (s.type === "thought" ? [] : [s]));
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
	const running =
		group.live ||
		operations.some(({ call }) => !call.completion && tools[call.toolCallId]?.process?.status === "running");
	const single = calls === 1 ? operations.find((s) => s.type === "call")?.call : undefined;
	const purpose = single && actionTitle(single.display, single.args, single.name, t, Boolean(approval));
	const summary = purpose || phrase(group.summary.counts) || (operations.length ? t("tools.preferences") : undefined);
	const toggle = () => {
		onToggle(group.key);
		setOpen(!open);
	};
	const revealFailure = () => {
		// Scroll once the group is no longer clipped and its header is no longer anchored.
		onToggle(group.key, (row) => {
			row.querySelector<HTMLElement>("[data-failed]")?.scrollIntoView({ block: "nearest" });
		});
		setOpen(true);
		for (const { call } of failed) setItemOpen(id, `call:${call.toolCallId}`, true);
	};
	return (
		<div data-activity="">
			<div className="flex min-w-0 items-center gap-1">
				<button
					type="button"
					aria-expanded={open}
					onClick={toggle}
					className={cn("group/group", PROCESS_ROW, PROCESS_ROW_HOVER, failed.length > 0 && "mr-0")}
				>
					<Stack
						aria-hidden="true"
						className={cn(
							"size-[15px] shrink-0 transition-colors",
							running ? "text-foreground" : "text-muted-foreground/80",
						)}
					/>
					{approval ? (
						<span className="min-w-0 flex-1 truncate text-amber-700 dark:text-amber-400">
							{t("tools.waitingApproval")}
						</span>
					) : waiting ? (
						<span className="min-w-0 flex-1 truncate">
							<ToolWaitLabel names={waiting} />
						</span>
					) : group.taskTitle ? (
						<>
							<span
								className="min-w-0 flex-1 truncate text-foreground/75 transition-colors group-hover/group:text-foreground"
								title={summary ? `${group.taskTitle} · ${summary}` : group.taskTitle}
							>
								{group.taskTitle}
							</span>
							{calls > 0 ? (
								<span className="shrink-0 text-xs tabular-nums text-muted-foreground/80">
									{t("tools.calls", { count: calls })}
								</span>
							) : running ? (
								<span className="shrink-0 text-xs text-muted-foreground/80">{t("chat.working")}</span>
							) : null}
						</>
					) : (
						<>
							<span className="min-w-0 flex-1 truncate">
								{summary || (running ? t("chat.working") : t("chat.thought"))}
							</span>
							{calls > 0 && (
								<span className="shrink-0 text-xs tabular-nums text-muted-foreground/80">
									{t("tools.calls", { count: calls })}
								</span>
							)}
						</>
					)}
					<ChevronRight
						className={cn(
							"size-3.5 shrink-0 opacity-60 transition-opacity group-hover/group:opacity-100 motion-safe:transition-[transform,opacity]",
							open && "rotate-90 opacity-100",
						)}
					/>
				</button>
				{failed.length > 0 && (
					<button
						type="button"
						onClick={revealFailure}
						className="shrink-0 rounded-md px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground transition-colors hover:bg-muted/65 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
					>
						{t("tools.failures", { count: failed.length })}
					</button>
				)}
			</div>
			<Collapse open={open} moveRows className="my-1 ml-[7px] space-y-0.5 border-l border-border/65 pl-3.5">
				{() =>
					group.steps.map((step) =>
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
					)
				}
			</Collapse>
		</div>
	);
}

export const ProcessGroup = memo(
	Activity,
	(a, b) =>
		a.pending === b.pending &&
		a.cwd === b.cwd &&
		a.onToggle === b.onToggle &&
		a.group.taskTitle === b.group.taskTitle &&
		a.group.live === b.group.live &&
		a.group.steps.length === b.group.steps.length &&
		a.group.steps.every((s, i) => sameStep(s, b.group.steps[i])) &&
		sameTools(a.tools, b.tools),
);
