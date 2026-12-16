import type { BackgroundProcess } from "@argonium/shared";
import { ChevronRight, TerminalSquare } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ProcessControl } from "@/components/ToolCallCard";
import { cn } from "@/lib/utils";

const COLLAPSED_LIMIT = 1;

/**
 * Running background commands of the whole session, including ones started on another branch whose
 * tool row is not in the transcript. They outlive runs and branch switches, so this is the one place
 * the user can always see and stop them.
 */
export function ProcessBar({ sessionId, processes }: { sessionId: string; processes: readonly BackgroundProcess[] }) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);
	if (processes.length === 0) return null;
	const collapsible = processes.length > COLLAPSED_LIMIT;
	const shown = expanded || !collapsible ? processes : processes.slice(-COLLAPSED_LIMIT);
	return (
		<div className="mb-2 rounded-xl border bg-muted/40 px-3 py-1.5 text-sm">
			{collapsible && (
				<button
					type="button"
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
					className="flex w-full items-center gap-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
				>
					<ChevronRight className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
					{t("composer.backgroundProcesses", { count: processes.length })}
				</button>
			)}
			<div className={cn(expanded && "max-h-40 overflow-y-auto")}>
				{shown.map((process) => (
					<div key={process.id} className="flex min-w-0 items-center gap-2 py-0.5">
						<TerminalSquare className="size-3.5 shrink-0 text-muted-foreground" />
						<code className="min-w-0 flex-1 truncate font-mono text-xs" title={process.command}>
							{process.command}
						</code>
						<ProcessControl process={process} sessionId={sessionId} />
					</div>
				))}
			</div>
		</div>
	);
}
