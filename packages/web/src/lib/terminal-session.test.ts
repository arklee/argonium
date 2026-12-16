import type { AgentClient, GlobalEvent, TerminalEvent } from "@argonium/shared";
import { beforeEach, expect, it, vi } from "vitest";
import { useTerminalWorkspace } from "@/stores/terminal-workspace";
import { followTerminal, startTerminal, watchTerminals } from "./terminal-session";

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
		changed: () => global?.({ type: "terminals_changed", cwd: "/a" }),
		output: (seq: number, data: string) => terminal?.({ type: "output", terminalId: "one", seq, data }),
	};
}

const selected = () => useTerminalWorkspace.getState().byCwd["/a"]?.terminal;
beforeEach(() => {
	useTerminalWorkspace.setState({ byCwd: {} });
});

it("ignores superseded lists and keeps a later explicit selection even across one → two → one", async () => {
	const b = backend();
	const tab = b.watch();
	const stale = b.next();
	b.changed();
	const terminals = [{ terminalId: "two" }, { terminalId: "one" }];
	await b.next().resolve({ terminals });
	await stale.resolve({ terminals: [] });
	expect(b.view.update).toHaveBeenCalledExactlyOnceWith(terminals);
	expect(selected()).toBe("one");
	const creating = tab.create();
	tab.select("two");
	tab.select("one");
	b.next().resolve({ terminalId: "three" });
	await creating;
	expect(selected()).toBe("one");
	b.changed();
	await b.next().resolve({ terminals: [] });
	expect(selected()).toBeUndefined();
	expect(b.request.mock.calls.map(([method]) => method)).toEqual([
		"terminal.list",
		"terminal.list",
		"terminal.create",
		"terminal.list",
	]);
});

it("does not launch a second PTY on a quick return while the first creation is pending", async () => {
	const b = backend();
	const first = b.watch();
	await b.next().resolve({ terminals: [] });
	const create = b.next();
	first.dispose();
	b.watch();
	await b.next().resolve({ terminals: [] });
	expect(b.request).toHaveBeenCalledTimes(3);
	await create.resolve({ terminalId: "old" });
	expect(selected()).toBeUndefined();
});

it("does not recreate a closed last PTY on reconnect", async () => {
	const b = backend();
	const tab = b.watch();
	await b.next().resolve({ terminals: [] });
	await b.next().resolve({ terminalId: "first" });
	expect(selected()).toBe("first");
	b.changed();
	await b.next().resolve({ terminals: [] });
	expect(selected()).toBeUndefined();
	tab.dispose();
	b.client.connection = { status: "connected" };
	b.watch();
	await b.next().resolve({ terminals: [] });
	expect(b.request.mock.calls.filter(([method]) => method === "terminal.create")).toHaveLength(1);
});

it("does not auto-create behind a manual start, and follows changes without losing the selection", async () => {
	const b = backend();
	const tab = b.watch();
	const creating = tab.create();
	await b.next().resolve({ terminals: [] });
	b.changed();
	b.next().resolve({ terminalId: "manual" });
	await creating;
	const terminals = [{ terminalId: "manual" }, { terminalId: "other" }];
	await b.next().resolve({ terminals });
	expect(selected()).toBe("manual");
	expect(b.view.update).toHaveBeenLastCalledWith(terminals);
	expect(b.request).toHaveBeenCalledTimes(3);
});

it("executes every manual start during auto-start and only selects the last request, not the last reply", async () => {
	const b = backend();
	const tab = b.watch();
	await b.next().resolve({ terminals: [] });
	const auto = b.next();
	const first = tab.create();
	const earlier = b.next();
	const last = tab.create();
	expect(b.request.mock.calls.filter(([method]) => method === "terminal.create")).toHaveLength(3);
	b.next().resolve({ terminalId: "last" });
	await last;
	earlier.resolve({ terminalId: "first" });
	await first;
	await auto.resolve({ terminalId: "auto" });
	expect(selected()).toBe("last");
});

it("selects the file-tree launch after a newly mounted view temporarily shows an existing terminal", async () => {
	const b = backend();
	const launching = startTerminal(b.client as unknown as AgentClient, "/a", {
		startDir: "/a/src",
		onReady: (id) => useTerminalWorkspace.getState().setActiveTerminal("/a", id),
	});
	const reply = b.next();
	b.watch();
	await b.next().resolve({ terminals: [{ terminalId: "old" }] });
	expect(selected()).toBe("old");
	reply.resolve({ terminalId: "new" });
	await launching;
	expect(selected()).toBe("new");
	expect(b.request.mock.calls.map(([method]) => method)).toEqual(["terminal.create", "terminal.list"]);
});

it("does not auto-start over a pending file-tree launch or override a manual selection", async () => {
	const b = backend();
	const onReady = vi.fn();
	const launching = startTerminal(b.client as unknown as AgentClient, "/a", { startDir: "/a/src", onReady });
	const reply = b.next();
	const tab = b.watch();
	await b.next().resolve({ terminals: [] });
	expect(b.request).toHaveBeenCalledTimes(2);
	tab.select("other");
	reply.resolve({ terminalId: "tree" });
	await launching;
	expect(onReady).not.toHaveBeenCalled();
	expect(selected()).toBe("other");
});

it("invalidates pending operations on reconnect, even before effect cleanup", async () => {
	const b = backend();
	const old = b.watch();
	const list = b.next();
	const creating = old.create();
	const create = b.next();
	old.close("one");
	old.rename("two", "old");
	b.client.connection = { status: "connected" };
	useTerminalWorkspace.getState().setActiveTerminal("/a", "new");
	await list.resolve({ terminals: [] });
	create.resolve({ terminalId: "old" });
	await creating;
	await b.next().reject(new Error("old close"));
	await b.next().reject(new Error("old rename"));
	expect(selected()).toBe("new");
	expect(b.view.update).not.toHaveBeenCalled();
	expect(b.view.notify).not.toHaveBeenCalled();
	expect(b.request).toHaveBeenCalledTimes(4);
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
