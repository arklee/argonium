import { Bot, CheckCircle2, ChevronRight, CircleAlert, Info, Layers, TerminalSquare } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AnsiBlock } from "@/components/AnsiBlock";
import { Collapse } from "@/components/Collapse";
import { SubagentNotice } from "@/components/subagents/SubagentNotice";
import { MessagePresentation } from "@/gui/adapters/renderers";
import type { NoticeItem } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { JobNotice, jobResult } from "./JobNotice";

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
	const jobs = [{ title: item.title, text: item.text }, ...item.shell!.additional];
	const failed = jobs.filter((job) => jobResult(job.title)?.status !== "completed").length;
	return (
		<div className="rounded-xl border bg-muted/20 text-[13px]">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 font-medium hover:bg-muted/50"
			>
				{failed ? (
					<CircleAlert className="size-4 text-destructive" />
				) : (
					<CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
				)}
				{failed
					? t("jobs.notice.batchFailed", { count: jobs.length, failed: String(failed) })
					: t("jobs.notice.batch", { count: jobs.length })}
				<ChevronRight
					className={cn("ml-auto size-3.5 text-muted-foreground transition-transform", open && "rotate-90")}
				/>
			</button>
			<Collapse open={open} className="space-y-1 px-2 pb-2">
				{jobs.map((job) => (
					<Notice key={job.title} item={{ ...item, ...job, shell: undefined }} />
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
