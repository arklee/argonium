import type { BackgroundProcess } from "@argonium/shared";
import { TerminalSquare } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CommandDock } from "@/components/TaskDock";
import { ProcessControl } from "@/components/ToolCallCard";

/**
 * Running background commands of the whole session, including ones started on another branch whose
 * tool row is not in the transcript. They outlive runs and branch switches, so this is the one place
 * the user can always see and stop them.
 */
export function ProcessBar({ sessionId, processes }: { sessionId: string; processes: readonly BackgroundProcess[] }) {
	const { t } = useTranslation();
	if (processes.length === 0) return null;
	return (
		<CommandDock key={sessionId} label={t("composer.backgroundProcesses", { count: processes.length })}>
			{() =>
				processes.map((process) => (
					<div key={process.id} className="flex min-h-8 min-w-0 items-center gap-2 px-2.5">
						<TerminalSquare className="size-3.5 shrink-0 text-muted-foreground" />
						<code className="min-w-0 flex-1 truncate font-mono text-xs" title={process.command}>
							{process.command}
						</code>
						<ProcessControl process={process} sessionId={sessionId} />
					</div>
				))
			}
		</CommandDock>
	);
}
