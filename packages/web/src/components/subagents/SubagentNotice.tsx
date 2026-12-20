import type { SubagentNoticeInfo, SubagentRecord } from "@argonium/shared";
import { Bot, ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { PROCESS_ROW, PROCESS_ROW_HOVER } from "@/components/transcript/row";
import { formatElapsed } from "@/lib/format";
import { useSubagentLinks } from "@/lib/subagents";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { SubagentStatusIcon } from "./SubagentRow";

/** A `notice` item with variant "subagent": results sent to the model, or a run the user started with `@`. */
function useKnownSubagents(ids: readonly string[]): SubagentRecord[] {
	const sessionId = useTranscriptSessionId();
	const subagents = useApp((s) => (sessionId ? s.sessionStates[sessionId]?.subagents : undefined));
	return useMemo(() => {
		const map = new Map(subagents?.map((r) => [r.id, r]));
		return ids.map((id) => map.get(id)).filter((r) => r !== undefined);
	}, [subagents, ids]);
}

export function SubagentNotice({ info, fallbackTitle }: { info: SubagentNoticeInfo; fallbackTitle: string }) {
	const { t } = useTranslation();
	const known = useKnownSubagents(info.subagentIds);
	const links = useSubagentLinks();
	if (known.length === 0) {
		return (
			<div className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
				<Bot className="size-3.5 shrink-0" />
				<span className="truncate">{fallbackTitle}</span>
			</div>
		);
	}
	const title =
		info.event === "started"
			? t("subagents.notice.started", { name: known[0]!.handle })
			: info.held
				? t("subagents.notice.held", { count: known.length })
				: t("subagents.notice.results", { count: known.length });
	return (
		<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
			<Bot className="size-3.5 shrink-0" />
			<span className="font-medium">{title}</span>
			{known.map((record) => (
				<button
					key={record.id}
					type="button"
					disabled={!links}
					title={record.resultPreview || record.description}
					onClick={() => links?.open(record.id)}
					className={cn(
						"flex h-6 max-w-48 items-center gap-1 rounded-md border bg-background px-1.5 font-mono text-2xs text-foreground transition-colors",
						links ? "hover:bg-muted" : "cursor-default opacity-70",
					)}
				>
					<SubagentStatusIcon status={record.status} waitingApproval={record.waitingApproval} className="size-3" />
					<span className="truncate">{record.handle}</span>
				</button>
			))}
		</div>
	);
}

/** Handles shown by name on one line; the rest are counted. */
const MAX_HANDLES = 3;

/**
 * Subagent results that continued a turn (decisions D55): one process line, "✓ provider finished · 2m 44s",
 * each handle opening its subagent. Not a card: it is a step of the turn, like a tool call.
 */
export function SubagentNoticeLine({ info }: { info: SubagentNoticeInfo }) {
	const { t } = useTranslation();
	const known = useKnownSubagents(info.subagentIds);
	const links = useSubagentLinks();
	if (known.length === 0)
		return (
			<div className={PROCESS_ROW}>
				<Bot className="size-3.5 shrink-0" />
				<span className="min-w-0 truncate">{t("subagents.notice.results", { count: info.subagentIds.length })}</span>
			</div>
		);
	const single = known.length === 1 ? known[0] : undefined;
	const lead = known.find((r) => r.status !== "completed") ?? known[0]!;
	const duration =
		single?.startedAt !== undefined && single.endedAt !== undefined
			? formatElapsed(single.endedAt - single.startedAt)
			: undefined;
	const shown = known.slice(0, MAX_HANDLES);
	const content = (
		<>
			<SubagentStatusIcon status={lead.status} waitingApproval={lead.waitingApproval} className="size-[15px]" />
			<span className="flex min-w-0 items-center gap-1 truncate">
				{shown.map((record, i) => (
					<span key={record.id} className="flex min-w-0 items-center">
						{single ? (
							<span className="truncate font-mono fs-code text-foreground/85">{record.handle}</span>
						) : (
							<button
								type="button"
								disabled={!links}
								title={record.resultPreview || record.description}
								onClick={() => links?.open(record.id)}
								className="truncate rounded font-mono fs-code text-foreground/85 underline-offset-2 enabled:hover:text-foreground enabled:hover:underline"
							>
								{record.handle}
							</button>
						)}
						{i < shown.length - 1 && <span aria-hidden="true">,</span>}
					</span>
				))}
				{known.length > shown.length && <span className="shrink-0">+{known.length - shown.length}</span>}
			</span>
			<span className="shrink-0">{t("subagents.notice.finished")}</span>
			{duration && <span className="shrink-0 tabular-nums">· {duration}</span>}
		</>
	);
	if (!single) return <div className={PROCESS_ROW}>{content}</div>;
	return (
		<button
			type="button"
			disabled={!links}
			title={single.resultPreview || single.description}
			onClick={() => links?.open(single.id)}
			className={cn(PROCESS_ROW, links && PROCESS_ROW_HOVER, "group/notice")}
		>
			{content}
			{links && (
				<span className="ml-auto flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/notice:opacity-100 group-focus-visible/notice:opacity-100">
					{t("subagents.notice.viewResult")}
					<ChevronRight className="size-3.5" />
				</span>
			)}
		</button>
	);
}
