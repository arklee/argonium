import { Inbox } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DismissTask, useDockTasks } from "@/components/TaskDock";
import { Button } from "@/components/ui/button";
import { isActiveSubagent, sortActiveSubagents } from "@/lib/subagents";
import { type SubagentList, SubagentRow } from "./SubagentRow";

export function SubagentDock({ records, open, busy, deliver }: SubagentList) {
	const { t } = useTranslation();
	const { live, recent, dismiss } = useDockTasks(records, (record) => isActiveSubagent(record.status));
	const rows = [...sortActiveSubagents(live), ...recent.reverse()];
	const held = records.filter((r) => r.delivery === "held").length;
	if (!rows.length && !held) return null;
	return (
		<div className="mb-2 overflow-hidden rounded-xl border bg-muted/30 text-xs text-muted-foreground">
			{rows.length > 0 && (
				<div className="max-h-[min(7rem,16dvh)] divide-y overflow-y-auto overscroll-contain">
					{rows.map((record) => (
						<SubagentRow
							key={record.id}
							record={record}
							compact
							showFacts={false}
							onOpen={() => open(record.id)}
							onStop={record.stop}
							trailing={!isActiveSubagent(record.status) && <DismissTask onClick={() => dismiss(record.id)} />}
						/>
					))}
				</div>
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
