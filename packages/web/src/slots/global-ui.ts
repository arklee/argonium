import type { AgentClient, ConnectionState, ExtensionClientInfo, GlobalEvent } from "@argonium/shared";
import { create } from "zustand";

interface GlobalExtensionUiState {
	connection?: ConnectionState;
	clients: Record<string, ExtensionClientInfo>;
	states: Record<string, unknown>;
}

/** Backend-wide extension UI clients and states (even with no open session). */
export const useGlobalExtensionUi = create<GlobalExtensionUiState>(() => ({ clients: {}, states: {} }));

type Change = Extract<GlobalEvent, { type: "global_extension_client_changed" | "global_extension_state_changed" }>;
function apply(state: GlobalExtensionUiState, event: Change): GlobalExtensionUiState {
	const key = event.type === "global_extension_client_changed" ? "clients" : "states";
	const value = event.type === "global_extension_client_changed" ? event.client : event.state;
	const next = { ...state[key], [event.namespace]: value };
	if (value === undefined) delete next[event.namespace];
	return { ...state, [key]: next };
}

/** Subscribe before requesting the snapshot. Never replace a newer declaration with a late reply. */
export function watchGlobalUi(client: AgentClient) {
	const connection = client.connection;
	let active = true;
	let queue: Change[] | undefined = [];
	const unsubscribe = client.onGlobalEvent((event) => {
		if (
			!active ||
			(event.type !== "global_extension_client_changed" && event.type !== "global_extension_state_changed")
		)
			return;
		if (queue) queue.push(event);
		else useGlobalExtensionUi.setState((s) => apply(s, event));
	});
	void client
		.request("extensions.globalUi", {})
		.catch(() => {
			if (active) console.warn("[GUI] global UI snapshot failed");
			return { clients: {}, states: {} };
		})
		.then((snapshot) => {
			if (!active || client.connection !== connection) return;
			const merged = queue!.reduce<GlobalExtensionUiState>(apply, { ...snapshot, connection });
			queue = undefined;
			useGlobalExtensionUi.setState(merged);
		});
	return () => {
		active = false;
		unsubscribe();
		if (useGlobalExtensionUi.getState().connection === connection)
			useGlobalExtensionUi.setState({ clients: {}, states: {}, connection: undefined });
	};
}
