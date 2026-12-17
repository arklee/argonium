import { createStore } from "zustand/vanilla";

interface TerminalRef {
	index: number;
	terminalId: string;
	initialTitle?: string;
}

/** A browser tab reload can offer the same session's PTYs without retaining command or output data. */
function references(owner: string): TerminalRef[] {
	try {
		const data = JSON.parse(sessionStorage.getItem(owner) ?? "[]");
		return data.filter(
			(item: TerminalRef) =>
				Number.isSafeInteger(item?.index) &&
				item.index > 0 &&
				typeof item.terminalId === "string" &&
				(item.initialTitle === undefined || typeof item.initialTitle === "string"),
		);
	} catch {
		return [];
	}
}

export function terminalLaunch(index: number, scope?: string, saved?: TerminalRef) {
	const owner = scope && `argonium.terminals.${scope}`;
	const launch = createStore<{
		index: number;
		terminalId?: string;
		initialTitle?: string;
		title?: string;
		error?: string;
		missing?: boolean;
	}>(() => ({ index, terminalId: saved?.terminalId, initialTitle: saved?.initialTitle }));
	function remember(ref: TerminalRef, remove = false) {
		if (!owner) return;
		const others = references(owner).filter((item) => item.terminalId !== ref.terminalId);
		if (!remove) others.push(ref);
		try {
			if (others.length) sessionStorage.setItem(owner, JSON.stringify(others));
			else sessionStorage.removeItem(owner);
		} catch {
			// In-memory switching still works with browser storage disabled.
		}
	}
	return Object.assign(launch, {
		ready(terminalId: string, initialTitle: string) {
			remember({ index, terminalId, initialTitle });
			launch.setState({ terminalId, initialTitle });
		},
		forget() {
			const { terminalId } = launch.getState();
			if (terminalId) remember({ index, terminalId }, true);
		},
	});
}

export type TerminalLaunch = ReturnType<typeof terminalLaunch>;

export function restoreTerminals(scope?: string) {
	if (!scope) return [];
	return references(`argonium.terminals.${scope}`)
		.sort((a, b) => a.index - b.index)
		.map((ref) => terminalLaunch(ref.index, scope, ref));
}
