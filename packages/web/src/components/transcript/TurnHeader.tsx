import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatElapsed } from "@/lib/format";
import type { Turn } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";

/** Subagents whose results the settled part of a turn took in (decisions D55). */
function settledSubagents(turn: Turn): number {
	const ids = new Set<string>();
	for (const entry of turn.entries.slice(0, turn.settled))
		if (entry.type === "notice") for (const id of entry.item.subagent?.subagentIds ?? []) ids.add(id);
	return ids.size;
}

/**
 * "Worked for 1m 12s" above a turn's settled work: folds its process and intermediate replies (decisions D45).
 * The time is working time, without waits for subagents between stretches (D55). A hairline under it parts
 * the work from the answer.
 */
export function TurnHeader({ turn, open, onToggle }: { turn: Turn; open: boolean; onToggle: () => void }) {
	const { t } = useTranslation();
	const duration = turn.settledMs !== undefined ? formatElapsed(turn.settledMs) : undefined;
	const subagents = settledSubagents(turn);
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-expanded={open}
			className="flex w-full min-w-0 items-center gap-1 border-b-[0.5px] border-border pb-2 text-left text-[0.9em] text-muted-foreground transition-colors hover:text-foreground"
		>
			<span className="min-w-0 truncate">
				{duration ? t("chat.workedFor", { duration }) : t("chat.worked")}
				{subagents > 0 && ` · ${t("chat.subagentCount", { count: subagents })}`}
			</span>
			<ChevronDown className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
		</button>
	);
}
