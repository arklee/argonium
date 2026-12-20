import { type TodoSnapshot, todoProgress } from "@argonium/shared";
import { CheckCircle2, ChevronRight, CircleAlert, CircleDashed, PauseCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatElapsed } from "@/lib/format";
import { setItemOpen } from "@/lib/transcript/disclosure";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import type { Row } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";

const trigger =
	"inline-flex min-h-[var(--process-row-h)] items-center gap-1.5 rounded-sm hover:text-foreground aria-expanded:text-foreground";

/** Two siblings, not a checklist nested inside a tool disclosure. */
export function TurnSummary({ row, snapshot }: { row: Extract<Row, { kind: "summary" }>; snapshot?: TodoSnapshot }) {
	const { t } = useTranslation();
	const session = useTranscriptSessionId();
	const { turn, work, tasks, workOpen, tasksOpen } = row;
	const time = turn.workMs && turn.workMs >= 1000 ? t("todo.worked", { time: formatElapsed(turn.workMs) }) : undefined;
	const progress = tasks && snapshot ? todoProgress(snapshot.items) : undefined;
	const Icon = progress?.failed
		? CircleAlert
		: !progress?.finished
			? PauseCircle
			: progress.skipped
				? CircleDashed
				: CheckCircle2;
	return (
		<div className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
			{work ? (
				<button
					type="button"
					className={trigger}
					aria-expanded={workOpen}
					onClick={() => setItemOpen(session, `work:${turn.id}`, !workOpen)}
				>
					{time ?? t("todo.process")}
					<ChevronRight className={cn("size-3.5", workOpen && "rotate-90")} />
				</button>
			) : time ? (
				<span>{time}</span>
			) : null}
			{progress && (
				<button
					type="button"
					className={cn(trigger, "tabular-nums")}
					aria-expanded={tasksOpen}
					onClick={() => setItemOpen(session, `tasks:${turn.id}`, !tasksOpen)}
				>
					<Icon className={cn("size-3.5", progress.failed > 0 && "text-destructive")} />
					{progress.total > 0 && t("todo.steps", { done: String(progress.done), total: String(progress.total) })}
					{progress.skipped > 0 &&
						`${progress.total ? " · " : ""}${t("todo.skipCount", { n: String(progress.skipped) })}`}
					{progress.failed > 0 && (
						<span className="text-destructive">· {t("todo.failCount", { n: String(progress.failed) })}</span>
					)}
					{!progress.finished && !progress.failed && `· ${t("todo.unfinished")}`}
				</button>
			)}
		</div>
	);
}
