import { useEffect, useMemo } from "react";
import { getClient, useApp } from "@/stores/app";
import { useGlobalExtensionUi } from "./global-ui";
import {
	isOwnerAvailable,
	type SlotEntry,
	type SlotName,
	setGlobalExtensions,
	sortedEntries,
	useSlots,
} from "./registry";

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
	const globalExtensions = useSlots((s) => s.globalExtensions);
	const globalClients = useGlobalExtensionUi((s) => s.clients);
	const capabilities = useApp((s) =>
		s.connection?.status === "connected" ? s.connection.capabilities : noCapabilities,
	);
	const id = useApp((s) => sessionId ?? workSessionId(s));
	// Native header controls can display a cached snapshot while a session is reattaching.
	const present = useApp((s) => !!id && !!s.sessionStates[id] && (slot === "header.action" || !s.unloadedSessions[id]));
	const loadedExtensions = useApp((s) => (id ? s.sessionStates[id]?.loadedExtensions : undefined));
	const builtinSubagentTools = useApp((s) => (id ? s.sessionStates[id]?.builtinSubagentTools : undefined));
	const yieldedBuiltins = useApp((s) => (id ? s.sessionStates[id]?.yieldedBuiltins : undefined));
	const extensionClients = useApp((s) => (id ? s.sessionStates[id]?.extensionClients : undefined));
	return useMemo(() => {
		const session = present ? { loadedExtensions, extensionClients, builtinSubagentTools, yieldedBuiltins } : undefined;
		return sortedEntries(list).filter(({ owner }) =>
			isOwnerAvailable(owner, {
				capabilities,
				globalExtensions,
				globalClients,
				session: scope === "global" && !owner?.target ? undefined : session,
			}),
		);
	}, [
		list,
		scope,
		capabilities,
		present,
		loadedExtensions,
		extensionClients,
		builtinSubagentTools,
		yieldedBuiltins,
		globalExtensions,
		globalClients,
	]);
}

/** Keeps the global extension policy current while connected. Mount once. */
export function useGlobalExtensionsSync(): void {
	const connection = useApp((s) => s.connection);
	useEffect(() => {
		if (connection?.status !== "connected") {
			setGlobalExtensions(undefined);
			return;
		}
		const client = getClient();
		let active = true;
		const refresh = async () => {
			try {
				const { items } = await client.request("extensions.list", {});
				if (active) setGlobalExtensions(items);
			} catch {
				// Leave the previous list; entries stay shown when unknown.
			}
		};
		void refresh();
		const unsubscribe = client.onGlobalEvent((event) => {
			if (event.type === "extensions_changed") void refresh();
		});
		return () => {
			active = false;
			unsubscribe();
		};
	}, [connection]);
}
