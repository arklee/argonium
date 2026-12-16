import type { SessionState, SubagentRecord, SubagentStatus, ToolCallState } from "@argonium/shared";
import { create } from "zustand";
import { isOwnerAvailable, type SlotOwner, useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useTranscriptSessionId } from "./transcript/session-context";

export const nativeSubagentOwner: SlotOwner = {
	target: "session",
	extension: "builtin:subagent",
	capability: "subagents",
	when: ({ session }) => session?.builtinSubagentTools !== false,
};

/** Transcript links never borrow another session's provider or an external source with the same id. */
interface NativeLinks {
	open(parent: string, id: string): void;
	background(parent: string, record: SubagentRecord): void;
}

export const useNativeLinks = create<{ links?: NativeLinks }>(() => ({}));

export function useSubagentLinks() {
	const parent = useTranscriptSessionId();
	const links = useNativeLinks((s) => s.links);
	const globalExtensions = useSlots((s) => s.globalExtensions);
	const enabled = useApp(
		(s) =>
			!!parent &&
			parent === s.activeSessionId &&
			s.connection?.status === "connected" &&
			!s.unloadedSessions[parent] &&
			!s.syncingSessions[parent] &&
			isOwnerAvailable(nativeSubagentOwner, {
				session: s.sessionStates[parent],
				capabilities: s.connection.capabilities,
				globalExtensions,
			}),
	);
	const async = useAsyncSubagents();
	if (!links || !enabled || !parent) return;
	return {
		open: (id: string) => links.open(parent, id),
		background: async ? (record: SubagentRecord) => links.background(parent, record) : undefined,
	};
}

/** Background subagents (D47) are available on this connection. */
export function useAsyncSubagents(): boolean {
	return useApp((s) => s.connection?.status === "connected" && s.connection.capabilities.includes("subagents.async"));
}

export function isActiveSubagent(status: SubagentStatus): boolean {
	return status === "queued" || status === "running";
}

/** Sort active subagents so those waiting on approval surface first, then running, then queued. */
export function sortActiveSubagents<T extends Pick<SubagentRecord, "status" | "waitingApproval">>(
	records: readonly T[],
): T[] {
	const rank = (r: T) => (r.waitingApproval && r.status === "running" ? 0 : r.status === "running" ? 1 : 2);
	return [...records].sort((a, b) => rank(a) - rank(b));
}

/** Only old built-in subagent calls and synthesized mentions have native history links. */
export function isLegacySubagent(tool: ToolCallState | undefined): boolean {
	return tool?.name === "subagent" && !tool.recordedSource && (!tool.source || tool.source === "builtin");
}

export function findSubagent(
	state: SessionState | undefined,
	id: string | undefined,
	toolCallId?: string,
): SubagentRecord | undefined {
	if (!state) return undefined;
	if (id) return state.subagents?.find((record) => record.id === id);
	if (toolCallId) return state.subagents?.find((record) => record.toolCallId === toolCallId);
	return undefined;
}

/** The record for `id` (or `toolCallId` while foreground is starting) in `sessionId`'s state, live. */
export function useSubagent(
	sessionId: string | undefined,
	id: string | undefined,
	toolCallId?: string,
): SubagentRecord | undefined {
	return useApp((s) => (sessionId ? findSubagent(s.sessionStates[sessionId], id, toolCallId) : undefined));
}

/** Elapsed time of the current round: running uses now, finished uses its end. */
export function subagentElapsed(
	record: Pick<SubagentRecord, "startedAt" | "endedAt">,
	now: number,
): number | undefined {
	if (!record.startedAt) return undefined;
	return (record.endedAt ?? now) - record.startedAt;
}
