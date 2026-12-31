import type { AgentClient, GlobalEvent, TerminalEvent } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { followTerminal, watchTerminals } from "./terminal-session";

function backend() {
	const pending: { resolve(value: unknown): void; reject(error: unknown): void }[] = [];
	const request = vi.fn(
		(_method: string, _params: unknown) =>
			new Promise((resolve, reject) => {
				pending.push({ resolve, reject });
			}),
	);
	let global: ((event: GlobalEvent) => void) | undefined;
	let terminal: ((event: TerminalEvent) => void) | undefined;
	const client = {
		connection: { status: "connected" },
		request,
		onGlobalEvent(callback: typeof global) {
			global = callback;
			return () => {
				global = undefined;
			};
		},
		onTerminalEvent(callback: typeof terminal) {
			terminal = callback;
			return () => {
				terminal = undefined;
			};
		},
	};
	const view = { update: vi.fn(), failed: vi.fn(), notify: vi.fn() };
	return {
		view,
		client,
		request,
		watch: () => watchTerminals(client as unknown as AgentClient, "/a", view),
		next: () => pending.shift()!,
		worker: (slot: number, ready: boolean) =>
			global?.({ type: "worker_changed", worker: { slot, ready, generation: "next" } }),
		changed: () => global?.({ type: "terminals_changed", cwd: "/a" }),
		output: (seq: number, data: string) => terminal?.({ type: "output", terminalId: "one", seq, data }),
	};
}

it("ignores stale list results and accepts only the latest snapshot", async () => {
	const b = backend();
	b.watch();
	const stale = b.next();
	b.changed();
	const terminals = [{ terminalId: "two" }, { terminalId: "one" }];
	await b.next().resolve({ terminals });
	await stale.resolve({ terminals: [] });
	expect(b.view.update).toHaveBeenCalledExactlyOnceWith(terminals);
	expect(b.request).toHaveBeenCalledTimes(2);
});

it.each(["empty", "other session", "stopped"])(
	"lists %s terminals without creating, attaching or closing anything",
	async (kind) => {
		const b = backend();
		const terminals =
			kind === "empty" ? [] : [{ terminalId: "other", status: kind === "stopped" ? "exited" : "running" }];
		const tab = b.watch();
		await b.next().resolve({ terminals });
		b.changed();
		await b.next().resolve({ terminals: [] });
		tab.dispose();
		expect(b.request.mock.calls.map(([method]) => method)).toEqual(["terminal.list", "terminal.list"]);
	},
);

it("invalidates pending operations on reconnect, even before effect cleanup", async () => {
	const b = backend();
	const old = b.watch();
	const list = b.next();
	old.rename("two", "old");
	b.client.connection = { status: "connected" };
	await list.resolve({ terminals: [] });
	await b.next().reject(new Error("old rename"));
	old.rename("two", "again");
	expect(b.view.update).not.toHaveBeenCalled();
	expect(b.view.notify).not.toHaveBeenCalled();
	expect(b.request).toHaveBeenCalledTimes(2);
});

it("ignores an in-flight screen replay on reconnect and never detaches the new connection", async () => {
	const b = backend();
	const tab = b.watch();
	await b.next().resolve({ terminals: [{ terminalId: "one" }] });
	const screen = { write: vi.fn(), failed: vi.fn() };
	const hide = followTerminal(tab, "one", 7, screen);
	b.client.connection = { status: "connected" };
	await b.next().resolve({ seq: 10, data: "old" });
	hide?.();
	expect(screen.write).not.toHaveBeenCalled();
	expect(b.request).toHaveBeenLastCalledWith("terminal.attach", { terminalId: "one", sinceSeq: 7 });
});

it("catches up output during attach and detaches without closing or writing a late snapshot", async () => {
	const b = backend();
	const tab = b.watch();
	await b.next().resolve({ terminals: [{ terminalId: "one" }] });
	const screen = { write: vi.fn(), failed: vi.fn() };
	const hide = followTerminal(tab, "one", undefined, screen);
	b.output(4, "cd");
	await b.next().resolve({ reset: true, seq: 2, data: "ab" });
	expect(b.request).toHaveBeenLastCalledWith("terminal.attach", { terminalId: "one", sinceSeq: 2 });
	await b.next().resolve({ reset: false, seq: 4, data: "cd" });
	b.output(5, "de");
	b.output(8, "h");
	hide?.();
	await b.next().resolve({ reset: false, seq: 8, data: "fgh" });
	expect(screen.write.mock.calls.map(([data]) => data)).toEqual(["ab", "cd", "e"]);
	expect(b.request).toHaveBeenLastCalledWith("terminal.detach", { terminalId: "one" });
	expect(b.request.mock.calls.some(([method]) => method === "terminal.close")).toBe(false);
});

it("drops lost PTYs only on primary loss and refreshes without relaunching", async () => {
	const b = backend();
	b.watch();
	const old = b.next();
	b.worker(1, false);
	b.worker(1, true);
	expect(b.view.update).not.toHaveBeenCalled();
	b.worker(0, false);
	await old.resolve({ terminals: [{ terminalId: "old" }] });
	expect(b.view.update).toHaveBeenCalledExactlyOnceWith([]);
	b.worker(0, true);
	await b.next().resolve({ terminals: [] });
	expect(b.request.mock.calls.map(([method]) => method)).toEqual(["terminal.list", "terminal.list"]);
});
