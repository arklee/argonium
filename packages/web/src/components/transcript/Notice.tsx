import { TerminalLg } from "@openai/apps-sdk-ui/components/Icon";
import { Bot, ChevronRight, CircleAlert, Info, Layers, TerminalSquare } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AnsiBlock } from "@/components/AnsiBlock";
import { Collapse } from "@/components/Collapse";
import { SubagentNotice } from "@/components/subagents/SubagentNotice";
import { MessagePresentation } from "@/gui/adapters/renderers";
import { jobParts, jobResult } from "@/lib/transcript/jobs";
import type { NoticeItem } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { JobNotice } from "./JobNotice";
import { PROCESS_ROW, PROCESS_ROW_HOVER } from "./row";

const NOTICE_ICON = {
	compaction: Layers,
	branchSummary: Layers,
	bash: TerminalSquare,
	custom: Info,
	error: Info,
	info: Info,
	subagent: Bot,
} as const;

export function Notice({ item }: { item: NoticeItem }) {
	if (item.variant === "subagent" && item.subagent)
		return <SubagentNotice info={item.subagent} fallbackTitle={item.title} />;
	if (item.shell?.additional.length) return <JobBatch item={item} />;
	const result = item.variant === "info" && jobResult(item.title);
	if (result) return <JobNotice item={item} result={result} />;
	return item.variant === "custom" ? (
		<MessagePresentation item={item} fallback={<PlainNotice item={item} />} />
	) : (
		<PlainNotice item={item} />
	);
}

function JobBatch({ item }: { item: NoticeItem }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const jobs = jobParts(item);
	const statuses = jobs.map((job) => jobResult(job.title)?.status);
	const stopped = statuses.filter((status) => status === "stopped" || status === "restarted").length;
	const failed = jobs.length - stopped - statuses.filter((status) => status === "completed").length;
	return (
		<div>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className={cn(PROCESS_ROW, PROCESS_ROW_HOVER)}
			>
				{failed ? (
					<CircleAlert className="size-[15px] shrink-0 text-destructive" />
				) : (
					<TerminalLg aria-hidden="true" className="size-[15px] shrink-0" />
				)}
				<span className="truncate">
					{failed
						? t("jobs.notice.batchFailed", { count: jobs.length, failed: String(failed) })
						: stopped
							? t("jobs.notice.batchStopped", { count: jobs.length, stopped: String(stopped) })
							: t("jobs.notice.batch", { count: jobs.length })}
				</span>
				<ChevronRight
					className={cn("ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
				/>
			</button>
			<Collapse open={open} className="my-1 ml-1.5 space-y-0.5 border-l border-border/80 pl-4">
				{jobs.map((job) => (
					<Notice
						key={job.title}
						item={{
							...item,
							title: job.title,
							text: job.text,
							shell: { toolCallId: job.toolCallId, additional: [] },
						}}
					/>
				))}
			</Collapse>
		</div>
	);
}

function PlainNotice({ item }: { item: NoticeItem }) {
	const { t } = useTranslation();
	// An extension's renderer drew it: shown open, the way pi's TUI shows it.
	const lines = item.lines?.length ? item.lines : undefined;
	const [open, setOpen] = useState(Boolean(lines));
	const Icon = NOTICE_ICON[item.variant];
	// Compaction titles are Argon's own; other notices carry text from pi or extensions.
	const compaction = item.variant === "compaction";
	const title = compaction ? t(item.remoteCheckpoint ? "chat.compactedRemote" : "chat.compacted") : item.title;
	const text = compaction && item.remoteCheckpoint ? t("chat.compactedRemoteDetail") : item.text;
	return (
		<div className="rounded-lg border border-dashed px-3 py-2 text-[0.93em] text-muted-foreground">
			<button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setOpen((o) => !o)}>
				<Icon className="size-3.5 shrink-0" />
				<span className="min-w-0 flex-1 truncate font-medium">{title}</span>
				{(lines || text) && <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />}
			</button>
			{lines ? (
				<Collapse open={open} className="pt-2">
					<AnsiBlock lines={lines} />
				</Collapse>
			) : (
				text && (
					<Collapse open={open} className="select-text pt-2 text-[0.93em] whitespace-pre-wrap">
						{text}
					</Collapse>
				)
			)}
		</div>
	);
}
