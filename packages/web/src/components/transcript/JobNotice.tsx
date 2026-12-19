import { ArrowUpRight, CheckCircle2, ChevronRight, CircleAlert, CircleStop } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Collapse } from "@/components/Collapse";
import { openLog } from "@/components/JobsPanel";
import { formatElapsed } from "@/lib/format";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import { actionPurpose } from "@/lib/transcript/tool-title";
import type { NoticeItem } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { PROCESS_DETAIL } from "./row";

interface Result {
	id: string;
	status: "completed" | "failed" | "stopped" | "interrupted" | "notStarted" | "restarted";
	seconds?: number;
	code?: string;
	reason?: string;
}

// Both saved sessions and live notices carry the model-facing header from endNotice.
// Only recognize known gateway formats; leave unrelated information notices intact.
export function jobResult(title: string): Result | undefined {
	const restart = /^\[background job ([\da-f]{6}) was stopped: the gateway restarted\]$/.exec(title);
	if (restart?.[1]) return { id: restart[1], status: "restarted" };
	const match = /^\[background job ([\da-f]{6}) ended after (\d+)s\] \[(.+)\]$/.exec(title);
	if (!match?.[1] || !match[3]) return;
	const job = { id: match[1], seconds: Number(match[2]) };
	const reason = match[3];
	const code = /^exit code: (-?\d+)$/.exec(reason)?.[1];
	if (code) return { ...job, code, status: code === "0" ? "completed" : "failed" };
	if (reason.startsWith("stopped by ")) return { ...job, status: "stopped", reason };
	if (reason.startsWith("ended by signal ")) return { ...job, status: "interrupted", reason };
	if (reason.startsWith("could not start: ")) return { ...job, status: "notStarted", reason };
}

export function JobNotice({ item, result }: { item: NoticeItem; result: Result }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const sessionId = useTranscriptSessionId();
	const job = useApp((s) =>
		sessionId && s.activeSessionId === sessionId
			? s.sessionStates[sessionId]?.jobs?.find(
					(j) => j.id === result.id && j.background && j.endedAt !== undefined && j.endedAt <= item.timestamp,
				)
			: undefined,
	);
	const purpose = useApp((s) =>
		sessionId && job?.toolCallId ? actionPurpose(s.sessionStates[sessionId]?.tools[job.toolCallId]?.args) : undefined,
	);
	const success = result.status === "completed";
	const stopped = result.status === "stopped" || result.status === "restarted";
	const Icon = success ? CheckCircle2 : stopped ? CircleStop : CircleAlert;
	return (
		<div className="rounded-xl border bg-muted/20 text-[13px]">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((value) => !value)}
				className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left hover:bg-muted/50"
			>
				<Icon
					className={cn(
						"size-4 shrink-0",
						success ? "text-emerald-600 dark:text-emerald-400" : stopped ? "text-muted-foreground" : "text-destructive",
					)}
				/>
				<span className={cn("font-medium", !success && !stopped && "text-destructive")}>
					{t(`jobs.notice.${result.status}`)}
				</span>
				{purpose && <span className="min-w-0 flex-1 truncate text-muted-foreground">{purpose}</span>}
				<span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
					{result.seconds !== undefined && formatElapsed(result.seconds * 1000)}
				</span>
				<ChevronRight
					className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
				/>
			</button>
			<Collapse open={open} className="px-3 pb-2">
				<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
					<span className="select-text font-mono">#{result.id}</span>
					{result.code ? t("tools.processExit", { code: result.code }) : result.reason}
					{sessionId && job && (
						<button
							type="button"
							onClick={() => openLog(sessionId, job)}
							className="ml-auto flex items-center gap-1 hover:text-foreground"
						>
							{t("jobs.notice.log")}
							<ArrowUpRight className="size-3.5" />
						</button>
					)}
				</div>
				{item.text && (
					<pre className={cn(PROCESS_DETAIL, "select-text whitespace-pre-wrap wrap-anywhere")}>{item.text}</pre>
				)}
			</Collapse>
		</div>
	);
}
