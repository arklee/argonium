import { useMemo } from "react";
import { useApp } from "@/stores/app";
import { isOwnerAvailable, type SlotEntry, type SlotName, sortedEntries, useSlots } from "./registry";

const noCapabilities: readonly string[] = [];

/** A read-only detail belongs to its parent; a composer always supplies its own session. */
export function workSessionId(s: ReturnType<typeof useApp.getState>) {
	const id = s.activeSessionId;
	if (!id) return undefined;
	const session = s.sessionStates[id];
	return session?.readOnly ? (session.parentSessionId ?? id) : id;
}

/** Use the same owner checks for composer, tab and settings. Subscribe only to eligibility metadata. */
export function useSlot<K extends SlotName>(
	slot: K,
	scope: "session" | "global" = "session",
	sessionId?: string,
): SlotEntry<K>[] {
	const list = useSlots((s) => s.entries[slot]) as SlotEntry<K>[];
	const capabilities = useApp((s) =>
		s.connection?.status === "connected" ? s.connection.capabilities : noCapabilities,
	);
	const id = useApp((s) => sessionId ?? workSessionId(s));
	// Native header controls can display a cached snapshot while a session is reattaching.
	const present = useApp((s) => !!id && !!s.sessionStates[id] && (slot === "header.action" || !s.unloadedSessions[id]));
	const loadedExtensions = useApp((s) => (id ? s.sessionStates[id]?.loadedExtensions : undefined));
	const builtinSubagentTools = useApp((s) => (id ? s.sessionStates[id]?.builtinSubagentTools : undefined));
	return useMemo(() => {
		const session = present ? { loadedExtensions, builtinSubagentTools } : undefined;
		return sortedEntries(list).filter(({ owner }) =>
			isOwnerAvailable(owner, {
				capabilities,
				session: scope === "global" && !owner?.target ? undefined : session,
			}),
		);
	}, [list, scope, capabilities, present, loadedExtensions, builtinSubagentTools]);
}
