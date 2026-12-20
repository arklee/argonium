import { Agent } from "@openai/apps-sdk-ui/components/Icon";
import { Hand, Inbox } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DismissTask, TaskDisclosure, useDockTasks } from "@/components/TaskDock";
import { Button } from "@/components/ui/button";
import { isActiveSubagent, sortActiveSubagents } from "@/lib/subagents";
import { type SubagentList, SubagentRow } from "./SubagentRow";

export function SubagentDock({ records, open, busy, deliver }: SubagentList) {
	const { t } = useTranslation();
	const { live, recent, dismiss } = useDockTasks(records, (record) => isActiveSubagent(record.status));
	const rows = [...live, ...recent];
	const held = records.filter((r) => r.delivery === "held").length;
	if (!rows.length && !held) return null;
	const counts = { running: 0, queued: 0, failed: 0, interrupted: 0, stopped: 0, completed: 0 };
	let waiting = 0;
	for (const row of rows) {
		if (row.status === "running" && row.waitingApproval) waiting++;
		else counts[row.status]++;
	}
	const summary: string[] = [t("chat.subagentCount", { count: rows.length })];
	if (waiting) summary.push(t("subagents.dock.waitingApproval", { count: waiting }));
	for (const status of Object.keys(counts) as (keyof typeof counts)[]) {
		if (counts[status]) summary.push(`${t(`subagents.status.${status}`)} ${counts[status]}`);
	}
	return (
		<div className="mb-2 overflow-hidden rounded-xl border bg-muted/30 text-xs text-muted-foreground">
			{rows.length > 0 && (
				<TaskDisclosure
					label={summary.join(" · ")}
					warning={waiting > 0}
					icon={waiting ? Hand : Agent}
					panelTitle={t("tools.subagent.showList")}
					onOpenTasks={() => open()}
					listClassName="@container/dock max-h-[min(7rem,16dvh)]"
				>
					{() =>
						[...sortActiveSubagents(live), ...recent.toReversed()].map((record) => (
							<SubagentRow
								key={record.id}
								record={record}
								dock
								onOpen={() => open(record.id)}
								onStop={record.stop}
								trailing={!isActiveSubagent(record.status) && <DismissTask onClick={() => dismiss(record.id)} />}
							/>
						))
					}
				</TaskDisclosure>
			)}
			{held > 0 && (
				<div className="flex items-center gap-2 border-t px-3 py-1.5 first:border-t-0">
					<Inbox className="size-3.5 shrink-0" />
					<button
						type="button"
						className="min-w-0 flex-1 truncate text-left hover:text-foreground"
						onClick={() => open()}
					>
						{t("subagents.dock.held", { count: held })}
					</button>
					<Button type="button" variant="outline" size="xs" disabled={busy || !deliver} onClick={deliver}>
						{t("subagents.dock.deliver")}
					</Button>
				</div>
			)}
		</div>
	);
}
