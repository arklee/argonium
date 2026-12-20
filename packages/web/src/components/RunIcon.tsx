import type { SessionJob, SubagentRunItem, SubagentStatus } from "@argonium/shared";
import { CheckCircle, Clock, PauseCircle, RadioSelected } from "@openai/apps-sdk-ui/components/Icon";
import { CircleAlert, CircleStop, Hand, XCircle } from "lucide-react";
import { IconSwap } from "@/components/IconSwap";

const states = {
	approval: [Hand, "text-amber-500"],
	running: [RadioSelected, "text-primary"],
	queued: [Clock, "text-muted-foreground"],
	completed: [CheckCircle, "text-emerald-600 dark:text-emerald-400"],
	failed: [XCircle, "text-destructive"],
	stopped: [CircleStop, "text-amber-500"],
	interrupted: [PauseCircle, "text-muted-foreground"],
	aborted: [CircleAlert, "text-amber-500"],
} as const;

/** Jobs, native agents and legacy runs use different names for successful completion. */
export function RunIcon({
	status,
	waitingApproval,
	className,
}: {
	status: SessionJob["status"] | SubagentStatus | SubagentRunItem["status"];
	waitingApproval?: boolean;
	className?: string;
}) {
	const state =
		waitingApproval && status === "running"
			? "approval"
			: status === "done" || status === "exited"
				? "completed"
				: status;
	const [icon, tone] = states[state];
	return <IconSwap icon={icon} state={state} tone={tone} className={className} />;
}
