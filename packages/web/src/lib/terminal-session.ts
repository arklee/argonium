import type { AgentClient, ConnectionState, TerminalInfo } from "@argonium/shared";
import { useTerminalWorkspace } from "@/stores/terminal-workspace";

// File-tree launches and tab clicks can overlap a first mount. Only automatic starts are deduplicated.
type Starts = { pending: number; latest: number };
const starting = new WeakMap<ConnectionState, Map<string, Starts>>();

export async function startTerminal(
	client: AgentClient,
	cwd: string,
	options: { automatic?: boolean; startDir?: string; onReady(terminalId: string): void },
) {
	const connection = client.connection;
	if (connection.status !== "connected") return;
	const pending = starting.get(connection) ?? new Map<string, Starts>();
	if (options.automatic && pending.has(cwd)) return;
	starting.set(connection, pending);
	const starts = pending.get(cwd) ?? { pending: 0, latest: 0 };
	pending.set(cwd, starts);
	starts.pending++;
	const ticket = ++starts.latest;
	try {
		const info = await client.request("terminal.create", {
			cwd,
			cols: 80,
			rows: 24,
			...(options.startDir === undefined ? {} : { startDir: options.startDir }),
		});
		if (ticket === starts.latest && client.connection === connection) options.onReady(info.terminalId);
	} finally {
		if (--starts.pending === 0) pending.delete(cwd);
	}
}

export function watchTerminals(
	client: AgentClient,
	cwd: string,
	view: {
		update(terminals: TerminalInfo[]): void;
		failed(error: unknown): void;
		notify(error: unknown, creating?: boolean): void;
	},
) {
	const connection = client.connection;
	let live = true;
	let initial = !starting.get(connection)?.has(cwd);
	let revision = 0;
	const current = () => live && client.connection === connection && connection.status === "connected";
	const selection = () => useTerminalWorkspace.getState().byCwd[cwd];
	function select(id: string | undefined) {
		if (current()) useTerminalWorkspace.getState().setActiveTerminal(cwd, id);
	}

	async function refresh() {
		if (!current()) return;
		const request = ++revision;
		const before = selection();
		try {
			const { terminals } = await client.request("terminal.list", { cwd });
			if (!current() || request !== revision) return;
			view.update(terminals);
			// An existing workspace with no selection may have explicitly closed its last PTY.
			const autoStart = initial && !before && !terminals.length;
			initial = false;
			if (before !== selection()) return;
			if (!terminals.some((item) => item.terminalId === before?.terminal)) {
				const fallback = terminals.at(-1)?.terminalId;
				if (before?.terminal !== fallback) select(fallback);
			}
			if (autoStart) void create(true);
		} catch (error) {
			if (current() && request === revision) view.failed(error);
		}
	}

	async function create(automatic = false) {
		if (!current()) return;
		initial = false;
		try {
			await startTerminal(client, cwd, { automatic, onReady: select });
		} catch (error) {
			if (current()) view.notify(error, true);
		}
	}

	// All mutations emit terminals_changed. Only ordered list results publish titles, status and membership;
	// a late rename or close response must not overwrite a newer snapshot.
	const stop = client.onGlobalEvent((event) => {
		if (event.type === "terminals_changed" && event.cwd === cwd) void refresh();
	});
	void refresh();
	function failed(error: unknown) {
		if (current()) view.notify(error);
	}
	return {
		client,
		connection,
		cwd,
		current,
		select(terminalId: string) {
			if (!current()) return;
			// A deliberate selection wins over every start in flight, even for one → two → one.
			const starts = starting.get(connection)?.get(cwd);
			if (starts) starts.latest++;
			select(terminalId);
		},
		create: () => create(),
		close(terminalId: string) {
			if (current()) void client.request("terminal.close", { terminalId }).catch(failed);
		},
		rename(terminalId: string, title: string) {
			if (current()) void client.request("terminal.rename", { terminalId, title }).catch(failed);
		},
		dispose() {
			live = false;
			stop();
		},
	};
}

export type TerminalSession = ReturnType<typeof watchTerminals>;

/** An attachment belongs to one visible screen, never to the lifetime of its PTY. */
export function followTerminal(
	{ client, connection, current }: TerminalSession,
	terminalId: string,
	seq: number | undefined,
	screen: { write(data: string, seq: number, reset?: boolean): void; failed(error: unknown): void },
) {
	if (!current()) return;
	let live = true;
	let attaching = false;
	let latest = 0;
	async function attach() {
		attaching = true;
		latest = 0;
		try {
			const result = await client.request("terminal.attach", { terminalId, sinceSeq: seq });
			if (!live || !current()) return;
			seq = result.seq;
			screen.write(result.data, seq, result.reset);
		} catch (error) {
			if (live && current()) screen.failed(error);
			return;
		} finally {
			attaching = false;
		}
		// Output can overtake the snapshot response. Catch up even if no further events arrive.
		if (latest > seq) void attach();
	}
	const stop = client.onTerminalEvent((event) => {
		if (!live || !current() || event.terminalId !== terminalId || event.type !== "output") return;
		if (attaching) {
			latest = Math.max(latest, event.seq);
			return;
		}
		const start = event.seq - event.data.length;
		if (seq === undefined || start > seq) return void attach();
		if (event.seq <= seq) return;
		screen.write(event.data.slice(seq - start), event.seq);
		seq = event.seq;
	});
	void attach();
	return () => {
		live = false;
		stop();
		if (client.connection === connection) void client.request("terminal.detach", { terminalId }).catch(() => {});
	};
}
