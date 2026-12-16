import type { ConnectionState } from "@argonium/shared";
import { useApp } from "@/stores/app";
import { useTreeView } from "@/stores/tree-view";

/**
 * Only the active, writable native conversation supplies actions. Its compact children and
 * external timelines never inherit the parent conversation's edit, fork, or navigation targets.
 */
export function transcriptActions(sessionId: string, connection: ConnectionState | undefined) {
	if (connection?.status !== "connected") return;
	const target = () => {
		const app = useApp.getState();
		const session = app.sessionStates[sessionId];
		if (
			app.connection !== connection ||
			app.activeSessionId !== sessionId ||
			!session ||
			session.readOnly ||
			app.syncingSessions[sessionId] ||
			app.unloadedSessions[sessionId]
		)
			return;
		return app;
	};
	const idle = () => {
		const app = target();
		const session = app?.sessionStates[sessionId];
		if (session?.status === "idle" && !session.compacting) return app;
	};
	return {
		async edit(itemId: string, text: string) {
			const app = idle();
			if (!app) return false;
			await app.editMessage(itemId, text);
			return true;
		},
		fork(itemId: string) {
			void target()?.forkMessage(sessionId, itemId);
		},
		switchBranch(itemId: string, direction: -1 | 1) {
			void idle()?.switchBranch(sessionId, itemId, direction);
		},
		locate: connection.capabilities.includes("sessions.tree")
			? (itemId: string) => {
					if (target()) void useTreeView.getState().locateEntry(sessionId, itemId);
				}
			: undefined,
		resume: connection.capabilities.includes("sessions.continue") ? () => void idle()?.continueTurn() : undefined,
	};
}

export type TranscriptActions = NonNullable<ReturnType<typeof transcriptActions>>;
