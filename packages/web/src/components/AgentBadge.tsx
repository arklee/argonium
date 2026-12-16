import type { SubagentRunItem } from "@argonium/shared";
import { agentColor, agentColorText } from "@/lib/agent-color";
import { cn } from "@/lib/utils";

/** Subagent name, as a colored badge when its definition sets `color`, else plain text. */
export function AgentBadge({
	name,
	displayName,
	color,
	className,
}: {
	name: string;
	displayName?: string;
	color?: string;
	className?: string;
}) {
	const bg = agentColor(color);
	const label = displayName || name;
	if (!bg) return <span className={className}>{label}</span>;
	return (
		<span
			className={cn("rounded px-1.5 py-px", className)}
			style={{ backgroundColor: bg, color: agentColorText(bg) }}
			title={displayName ? name : undefined}
		>
			{label}
		</span>
	);
}

/** Badge for one subagent run: agent label (colored when set), slot index, and the run's `@name`. */
export function SubagentRunBadge({ run }: { run: SubagentRunItem }) {
	const bg = agentColor(run.agentColor);
	const label = `${run.agentDisplayName || run.agent}${run.index === undefined ? "" : ` #${run.index}`}`;
	return (
		<span className="flex shrink-0 items-center gap-1">
			<span
				className={cn("rounded px-1.5 py-0.5 font-mono text-[11px] font-medium", !bg && "bg-muted")}
				style={bg ? { backgroundColor: bg, color: agentColorText(bg) } : undefined}
				title={run.agentDisplayName ? run.agent : undefined}
			>
				{label}
			</span>
			{run.runName && <span className="font-mono text-[11px] text-muted-foreground">@{run.runName}</span>}
		</span>
	);
}
