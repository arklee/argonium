import { expect, test, vi } from "vitest";
import { createSubagents, type StoredSubagent, type SubagentHost } from "./subagents.ts";

function gate() {
	let open!: () => void;
	const ready = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { ready, open };
}
function fixture() {
	const finish = gate();
	const writing = gate();
	const commit = gate();
	let records: StoredSubagent[] = [];
	const tell = vi.fn(async () => {});
	const host: SubagentHost = {
		context: {},
		sessions: () => ["s"],
		limit: () => 8,
		quiet: () => false,
		changed() {},
		waitingApproval: () => false,
		dropApprovals() {},
		checkExternal() {},
		settleWorktree: () => "",
		ensureWorktree() {},
		stored: () => records,
		async store(_, list) {
			if (list.some((record) => record.status === "completed")) {
				writing.open();
				await commit.ready;
			}
			records = list;
		},
		async create() {
			throw new Error("unexpected Pi conversation");
		},
		async conversation() {
			return undefined;
		},
		async runExternal(_session, _record, signal) {
			await Promise.race([
				finish.ready,
				new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
			]);
			signal.throwIfAborted();
			return { report: "done", toolUses: 1, sessionId: "external-1" };
		},
		tell,
		log: vi.fn(),
	};
	const agents = createSubagents(host);
	const start = (background = false) =>
		agents.start({
			sessionId: "s",
			agent: { name: "codex", readOnly: false, systemPrompt: "", transport: "cli" },
			prompt: "task",
			background,
			model: undefined,
		});
	return { agents, host, finish, writing, commit, tell, start };
}

test("a background request queued behind completion cannot restore running state", async () => {
	const { start, agents, finish, writing, commit, tell } = fixture();
	const { id } = await start();
	finish.open();
	await writing.ready;
	const moved = agents.background("s", id);
	commit.open();
	expect(await moved).toBe(0);
	expect(agents.find("s", id)).toMatchObject({ status: "completed", delivery: "inline", result: "done" });
	expect(tell).not.toHaveBeenCalled();
});

test("moving a fork to the background during the first read preserves mode and notifies once", async () => {
	const { host, agents, finish, commit, tell } = fixture();
	const reading = gate();
	let first = true;
	const conversation = {
		id: 1,
		async watch() {
			const initial = first;
			first = false;
			if (initial) {
				reading.open();
				await finish.ready;
			}
			return {
				value: { docs: {}, entries: initial ? [] : [{ kind: "pi.assistant", model: [{ content: "done" }] }] },
				stop: async () => {},
			};
		},
		submit: async () => ({ wait: async () => ({ status: "done" }) }),
		abort: async () => {},
	};
	host.create = async () => ({ conversation, forked: true });
	host.conversation = async () => conversation;
	const { id, handle } = await agents.start({
		sessionId: "s",
		agent: { name: "explore", readOnly: true, systemPrompt: "" },
		inheritContext: true,
		toolCallId: "call",
		prompt: "task",
		background: false,
		model: undefined,
	});
	await reading.ready;
	expect(await agents.background("s", id)).toBe(1);
	commit.open();
	finish.open();
	await agents.settled("s", id);
	expect(agents.find("s", id)).toMatchObject({ status: "completed", mode: "background", delivery: "delivered" });
	expect(handle).toBe("explore-1");
	expect(tell).toHaveBeenCalledTimes(1);
});

test("shutdown interrupts an external round and delivers the same notice as crash recovery", async () => {
	const { start, agents, tell } = fixture();
	const { id } = await start(true);
	await agents.closeExternal();
	expect(agents.find("s", id)).toMatchObject({ status: "interrupted", delivery: "delivered" });
	expect(tell).toHaveBeenCalledTimes(1);
	agents.resume();
	expect(tell).toHaveBeenCalledTimes(1);
});

test("background releases only foreground waits, and a cancelled output wait cannot swallow the notice", async () => {
	const { start, agents, finish, commit, tell } = fixture();
	const { id } = await start();
	const controller = new AbortController();
	const foreground = agents.settled("s", id, "foreground");
	const read = vi.fn();
	const output = agents.settled("s", id, "output", controller.signal).then(read);
	const completed = vi.fn();
	const end = agents.settled("s", id).then(completed);
	expect(await agents.background("s", id)).toBe(1);
	await foreground;
	await agents.settled("s", id, "foreground");
	expect(read).not.toHaveBeenCalled();
	expect(completed).not.toHaveBeenCalled();
	controller.abort();
	await output;
	commit.open();
	finish.open();
	await end;
	expect(tell).toHaveBeenCalledTimes(1);
});
