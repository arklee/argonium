import { TerminalLg } from "@openai/apps-sdk-ui/components/Icon";
import { ArrowUpRight, ChevronRight, CircleAlert, CircleStop } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Collapse } from "@/components/Collapse";
import { formatElapsed } from "@/lib/format";
import { openLog } from "@/lib/job-log";
import type { JobResult } from "@/lib/transcript/jobs";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import { actionPurpose } from "@/lib/transcript/tool-title";
import type { NoticeItem } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { PROCESS_DETAIL, PROCESS_ROW, PROCESS_ROW_HOVER } from "./row";

function useJob(id: string, timestamp: number, toolCallId?: string) {
	const sessionId = useTranscriptSessionId();
	const job = useApp((s) =>
		sessionId && s.activeSessionId === sessionId
			? s.sessionStates[sessionId]?.jobs?.find(
					(j) =>
						j.id === id &&
						j.background &&
						j.endedAt !== undefined &&
						// A write batch is timestamped at the first completion, not the last.
						(toolCallId ? j.toolCallId === toolCallId : j.endedAt <= timestamp),
				)
			: undefined,
	);
	return { sessionId, job };
}

export function JobEvidence({
	result,
	timestamp,
	toolCallId,
	text,
}: {
	result: JobResult;
	timestamp: number;
	toolCallId?: string;
	text?: string;
}) {
	const { t } = useTranslation();
	const { sessionId, job } = useJob(result.id, timestamp, toolCallId);
	return (
		<>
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
			{text && <pre className="select-text whitespace-pre-wrap wrap-anywhere">{text}</pre>}
		</>
	);
}

/** When the source command isn't on this page, retain a quiet, expandable process row. */
export function JobNotice({ item, result }: { item: NoticeItem; result: JobResult }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const toolCallId = item.shell?.toolCallId;
	const { sessionId, job } = useJob(result.id, item.timestamp, toolCallId);
	const purpose = useApp((s) =>
		sessionId && job?.toolCallId ? actionPurpose(s.sessionStates[sessionId]?.tools[job.toolCallId]?.args) : undefined,
	);
	const success = result.status === "completed";
	const stopped = result.status === "stopped" || result.status === "restarted";
	const Icon = success ? TerminalLg : stopped ? CircleStop : CircleAlert;
	return (
		<div>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen((value) => !value)}
				className={cn(PROCESS_ROW, PROCESS_ROW_HOVER)}
			>
				<Icon aria-hidden="true" className={cn("size-[15px] shrink-0", !success && !stopped && "text-destructive")} />
				<span className="truncate">{t(`jobs.notice.${result.status}`)}</span>
				{purpose && <span className="min-w-0 flex-1 truncate text-muted-foreground">{purpose}</span>}
				<span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
					{result.seconds !== undefined && formatElapsed(result.seconds * 1000)}
				</span>
				<ChevronRight
					className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
				/>
			</button>
			<Collapse open={open} className={cn(PROCESS_DETAIL, "space-y-2 text-[13px]")}>
				<JobEvidence result={result} timestamp={item.timestamp} toolCallId={toolCallId} text={item.text} />
			</Collapse>
		</div>
	);
}
