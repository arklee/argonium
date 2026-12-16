import type { AgentClient, GlobalEvent, SessionEventEnvelope } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { coalescer, scheduleFileTree, watchFileTree } from "./file-tree-refresh";

afterEach(() => vi.useRealTimers());

it("refreshes on connect and same-cwd activity, coalesces bursts, and stops on disconnect", () => {
	vi.useFakeTimers();
	let listener!: (e: SessionEventEnvelope) => void;
	const unsubscribe = vi.fn();
	const visibility = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
	const refresh = vi.fn();
	const stop = watchFileTree(
		{
			onSessionEvent: (fn) => {
				listener = fn;
				return unsubscribe;
			},
		},
		"/project",
		(id) => (id === "same" ? "/project" : "/other"),
		refresh,
		visibility,
	);
	vi.advanceTimersByTime(200);
	expect(refresh).toHaveBeenCalledTimes(1);
	const event = (sessionId: string): SessionEventEnvelope => ({
		sessionId,
		seq: 1,
		event: { type: "run_settled", aborted: false },
	});
	listener(event("other"));
	vi.advanceTimersByTime(200);
	expect(refresh).toHaveBeenCalledTimes(1);
	listener(event("same"));
	listener(event("same"));
	vi.advanceTimersByTime(200);
	expect(refresh).toHaveBeenCalledTimes(2);
	listener(event("same"));
	stop();
	vi.advanceTimersByTime(30_000);
	visibility.dispatchEvent(new Event("visibilitychange"));
	vi.advanceTimersByTime(200);
	expect(refresh).toHaveBeenCalledTimes(2);
	expect(unsubscribe).toHaveBeenCalledOnce();
});

it("polls external changes only while visible and refreshes on returning to the page", () => {
	vi.useFakeTimers();
	const visibility = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
	const refresh = vi.fn();
	const stop = watchFileTree({ onSessionEvent: () => () => {} }, "/project", () => undefined, refresh, visibility);
	vi.advanceTimersByTime(10_200);
	expect(refresh).toHaveBeenCalledTimes(2);
	visibility.visibilityState = "hidden";
	vi.advanceTimersByTime(30_000);
	expect(refresh).toHaveBeenCalledTimes(2);
	visibility.visibilityState = "visible";
	visibility.dispatchEvent(new Event("visibilitychange"));
	vi.advanceTimersByTime(200);
	expect(refresh).toHaveBeenCalledTimes(3);
	stop();
});

it("coalesces calls during a run into one rerun and ignores runs from before a reset", async () => {
	const resolvers: (() => void)[] = [];
	const task = vi.fn((_key: string) => new Promise<void>((resolve) => resolvers.push(resolve)));
	const { run, reset } = coalescer(task);
	run("a");
	run("a");
	run("a");
	run("b");
	expect(task).toHaveBeenCalledTimes(2);
	resolvers.shift()!();
	await vi.waitFor(() => expect(task).toHaveBeenCalledTimes(3));
	expect(task.mock.calls.map((c) => c[0])).toEqual(["a", "b", "a"]);
	reset();
	run("b");
	expect(task).toHaveBeenCalledTimes(4);
	for (const resolve of resolvers.splice(0)) resolve();
	await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	expect(task).toHaveBeenCalledTimes(4);
});

function treeFixture() {
	vi.useFakeTimers();
	const visibility = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
	let session!: (event: SessionEventEnvelope) => void;
	let global!: (event: GlobalEvent) => void;
	const client: Pick<AgentClient, "onSessionEvent" | "onGlobalEvent"> = {
		onSessionEvent(fn) {
			session = fn;
			return vi.fn();
		},
		onGlobalEvent(fn) {
			global = fn;
			return vi.fn();
		},
	};
	return {
		mount: (expanded: string[], fetchDir: Parameters<typeof scheduleFileTree>[4]) =>
			scheduleFileTree(client, "root", () => "root", expanded, fetchDir, visibility),
		change: (...directories: string[]) => global({ type: "fs_changed", directories }),
		emit: (event: SessionEventEnvelope["event"]) => session({ sessionId: "s", seq: 1, event }),
		show(visible: boolean) {
			visibility.visibilityState = visible ? "visible" : "hidden";
			visibility.dispatchEvent(new Event("visibilitychange"));
		},
	};
}

it("targets only affected listings, keeping collapsed listings dirty until reopened", async () => {
	const f = treeFixture();
	const calls: string[] = [];
	const tree = f.mount(["a", "b"], async (path) => {
		calls.push(path);
	});
	expect(calls.splice(0)).toEqual(["root", "a", "b"]);
	await vi.advanceTimersByTimeAsync(0);
	tree.expand(["a"]);
	f.change("b", "elsewhere");
	expect(calls).toEqual([]);
	f.change("a");
	expect(calls.splice(0)).toEqual(["a"]);
	tree.expand(["a", "b"]);
	expect(calls.splice(0)).toEqual(["b"]);
	f.show(false);
	f.change("root");
	await vi.advanceTimersByTimeAsync(20_000);
	expect(calls).toEqual([]);
	f.show(true);
	expect(calls.splice(0)).toEqual(["root", "a", "b"]);
	await vi.advanceTimersByTimeAsync(10_000);
	expect(calls.splice(0)).toEqual(["root", "a", "b"]);
	tree.refresh();
	expect(calls).toEqual(["root", "a", "b"]);
	tree.dispose();
});

it("skips confirmed reads only, batching unknown ends, shell and task settlement for 200ms", async () => {
	const f = treeFixture();
	const fetchDir = vi.fn(async () => {});
	const tree = f.mount([], fetchDir);
	const start = (toolCallId: string, name: string, source?: string) =>
		f.emit({ type: "tool_started", toolCallId, name, source, args: {} });
	const end = (toolCallId: string) =>
		f.emit({ type: "tool_ended", toolCallId, isError: false, output: "", imageCount: 0 });
	start("1", "read", "builtin");
	start("2", "bash", "builtin");
	end("1");
	await vi.advanceTimersByTimeAsync(250);
	expect(fetchDir).toHaveBeenCalledOnce();
	end("2");
	end("unknown");
	f.emit({ type: "run_settled", aborted: false });
	await vi.advanceTimersByTimeAsync(199);
	expect(fetchDir).toHaveBeenCalledOnce();
	await vi.advanceTimersByTimeAsync(1);
	expect(fetchDir).toHaveBeenCalledTimes(2);
	start("3", "read", "extension");
	end("3");
	await vi.advanceTimersByTimeAsync(200);
	expect(fetchDir).toHaveBeenCalledTimes(3);
	tree.dispose();
});

it("caps outstanding listings across remounts, ignores late results and folds queued work", async () => {
	const f = treeFixture();
	const finish: (() => void)[] = [];
	const results: string[] = [];
	const old = f.mount(["a", "b", "c", "d"], async (path, current) => {
		await new Promise<void>((resolve) => finish.push(resolve));
		if (current()) results.push(path);
	});
	expect(finish).toHaveLength(4);
	old.dispose();
	const tree = f.mount(["new"], async (path) => {
		results.push(path);
	});
	f.change("new");
	f.change("new");
	expect(results).toEqual([]);
	for (const resolve of finish) resolve();
	await vi.advanceTimersByTimeAsync(0);
	expect(results.sort()).toEqual(["new", "root"]);
	expect(finish).toHaveLength(4);
	tree.dispose();
});
