import type { AgentClient, TerminalInfo } from "@argonium/shared";

/** Status feed only. A list update never launches, adopts, removes or selects a PTY. */
export function watchTerminals(
	client: AgentClient,
	cwd: string,
	view: {
		update(terminals: TerminalInfo[]): void;
		failed(error: unknown): void;
		notify(error: unknown): void;
	},
) {
	const connection = client.connection;
	let live = true;

	let revision = 0;
	const current = () => live && client.connection === connection && connection.status === "connected";
	async function refresh() {
		if (!current()) return;
		const request = ++revision;

		try {
			const { terminals } = await client.request("terminal.list", { cwd });
			if (!current() || request !== revision) return;
			view.update(terminals);
		} catch (error) {
			if (current() && request === revision) view.failed(error);
		}
	}

	// All mutations emit terminals_changed. Only ordered list results publish titles, status and membership;
	// a late rename or close response must not overwrite a newer snapshot.
	const stop = client.onGlobalEvent((event) => {
		if (event.type === "terminals_changed" && event.cwd === cwd) void refresh();
		// All manual PTYs belong to the primary. A replacement cannot inherit them.
		if (event.type === "worker_changed" && event.worker.slot === 0 && current()) {
			if (event.worker.ready) void refresh();
			else {
				revision++;
				view.update([]);
			}
		}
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
