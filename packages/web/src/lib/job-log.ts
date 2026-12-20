import type { SessionJob } from "@argonium/shared";
import { useSidePanel } from "@/stores/side-panel";

/** Both transcript receipts and the task panel open the same per-session log tab. */
export function openLog(sessionId: string, job: SessionJob) {
	useSidePanel.getState().selectTab({
		key: `job:${sessionId}:${job.id}`,
		slot: "jobs",
		job: { sessionId, id: job.id, title: job.command.trim().split("\n")[0]?.slice(0, 64) || job.id },
	});
}
