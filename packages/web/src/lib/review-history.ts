import type { FileLocation } from "@/gui/adapters/file-navigation";
import { resolveFilePaths } from "@/lib/file-links";
import { reviewHistory } from "@/lib/transcript/build";
import { useApp } from "@/stores/app";
import type { DiffComment } from "@/stores/review-comments";

type HistoryEntries = ReturnType<typeof reviewHistory>;
const histories = new WeakMap<object, HistoryEntries>();

export function historyFor(cwd: string) {
	const { activeSessionId, sessionStates } = useApp.getState();
	const session = activeSessionId && sessionStates[activeSessionId];
	if (!session || session.cwd !== cwd) return [];
	const saved = histories.get(session);
	if (saved) return saved;
	const entries = reviewHistory(session);
	histories.set(session, entries);
	return entries;
}

/** Resolve against the active transcript only. A branch switch can remove the original turn. */
export function commentLocation(
	cwd: string,
	comment: DiffComment,
	history = historyFor(cwd),
): FileLocation | undefined {
	if (!comment.turn || comment.cwd !== cwd) return;
	const turn = history.find((entry) => entry.key === comment.turn?.key);
	const file = turn?.files.find(({ path }) => resolveFilePaths(path, cwd).absolutePath === comment.path);
	if (!turn || !file) return;
	const { step, index } = comment.turn;
	if (step !== undefined && !file.parts?.[step]) return;
	return {
		turnId: turn.key.slice("turn:".length),
		changes: turn.files,
		path: file.path,
		focus: { id: comment.id, step, index },
	};
}
