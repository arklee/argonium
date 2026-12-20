import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GoalState, SessionEvent } from "@argonium/shared";
import { fauxAssistantMessage as answer, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { advance } from "./goal.ts";
import { SessionRegistry, sessionIdOfPath } from "./sessions.ts";
import type { TodoState } from "./todo.ts";
import { goalCommand } from "./workflow-commands.ts";
import { GOAL, TODO, type Workflow } from "./workflow-state.ts";

it("distinguishes commands from ordinary requests and validates cumulative budgets", () => {
	expect(goalCommand("/goals")).toBeUndefined();
	expect(goalCommand("/goal -- edit README")).toEqual({ method: "start", objective: "edit README" });
	expect(goalCommand("/goal --tokens 25k do\nthis")).toEqual({ method: "start", budget: 25000, objective: "do\nthis" });
	expect(goalCommand("/goal resume --tokens 1M")).toEqual({ method: "resume", budget: 1000000 });
	for (const text of [
		"/goal --tokens 0 do",
		"/goal --tokens 1",
		"/goal resume --tokens -2",
		"/goal --tokens 2.5 do",
		"/goal --tokens 9007199254740992 do",
		"/goal edit",
	])
		expect(() => goalCommand(text)).toThrow();
});

it("bounds tool-only loops and continuations independently", () => {
	const state = (): Workflow => ({
		goal: { status: "active", objective: "task", tokens: 0, turns: 1, actionRevision: "a" },
		run: { submission: 1 as never, meter: 0, since: 0, attempt: 1, rounds: 0, stalled: 0 },
	});
	const tools = state();
	for (let i = 1; i < 100; i++) expect(advance(tools, { kind: "tools", evidence: String(i) }, false)).toBeNull();
	expect(advance(tools, { kind: "tools" }, false)).toEqual({ terminate: true });
	expect(tools.goal?.status).toBe("turn_limited");
	const repeated = state();
	for (let i = 0; i < 4; i++) advance(repeated, { kind: "tools", evidence: "same result" }, false);
	expect(repeated.goal).toMatchObject({ status: "blocked", stopReason: "stalled" });
	const turns = state();
	for (let i = 0; i < 20; i++) {
		advance(turns, { kind: "tools", evidence: `test ${i}` }, false);
		advance(turns, { kind: "answer" }, false);
	}
	expect(turns.goal).toMatchObject({ status: "turn_limited", turns: 20 });
});

const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	answer(fauxToolCall(name, args), { stopReason: "toolUse" });
const plan = (status: string) => tool("update_plan", { plan: [{ step: "  Verify  ", status }] });
const complete = () => tool("update_goal", { status: "complete" });
const ask = () => tool("ask", { prompts: [{ title: "Which target?" }] });

async function fixture(root: string, existing?: string) {
	const engine = await openEngine(
		loadConfig({
			ARGONIUM_HOME: join(root, "gateway"),
			ARGONIUM_CWD: root,
			ARGONIUM_FAUX: "1",
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_EXTERNAL_AGENTS: "off",
		}),
	);
	const fake = fauxProvider({ provider: "goal-test", models: [{ id: "test" }] });
	engine.models.models.setProvider(fake.provider);
	const events: SessionEvent[] = [];
	const registry = new SessionRegistry(
		engine,
		({ event }) => events.push(event),
		() => {},
	);
	const chat = existing ? await registry.open(existing) : await registry.create(root);
	const id = chat.id;
	await registry.update(id, (record) => {
		record.name = "work";
	});
	await engine.setModel(id, { provider: "goal-test", modelId: "test" }, "off", "temporary");
	engine.start();
	const goal = () => chat.state.extensionStates?.[GOAL] as GoalState | undefined;
	const todo = () => chat.state.extensionStates?.[TODO] as TodoState | undefined;
	const prompt = (text: string, key: string = crypto.randomUUID()) => registry.prompt(id, key, text, false);
	const idle = async () => {
		await chat.conversation.waitForIdle(context);
		await vi.waitFor(() => expect(chat.running).toBe(false));
	};
	return {
		engine,
		events,
		fake,
		registry,
		chat,
		goal,
		todo,
		prompt,
		idle,
		action: (method: string, options = {}, expectedRevision = goal()?.actionRevision) =>
			registry.extensionCall(id, GOAL, method, { ...options, expectedRevision }, "owner"),
		async close() {
			await chat.close();
			await engine.close();
		},
	};
}

function check(name: string, test: (s: Awaited<ReturnType<typeof fixture>>, root: string) => Promise<void>) {
	it(name, async () => {
		const root = mkdtempSync(join(tmpdir(), "argonium-goal-"));
		const s = await fixture(root);
		try {
			await test(s, root);
		} finally {
			await s.close();
			rmSync(root, { recursive: true, force: true });
		}
	}, 15000);
}

check("only briefs background jobs when a goal is admitted", async ({ engine, chat, prompt, fake, idle }) => {
	const job = {
		id: "job-1",
		sessionId: chat.id,
		command: "check example",
		cwd: "/",
		startedAt: Date.now(),
		background: true,
		logPath: "",
		bytes: 0,
		sandboxed: true,
	};
	vi.spyOn(engine.jobs, "list").mockImplementation(() => [job]);
	const briefings = async () =>
		(await chat.conversation.context(context)).entries.filter((entry) => entry.kind === "argonium.job-briefing");
	await engine.setPlanMode(chat.id, true);
	await expect(prompt("/goal test", "start")).rejects.toThrow(/Plan Mode/);
	await engine.setPlanMode(chat.id, false);
	await expect(prompt("/goal resume")).rejects.toThrow(/No paused/);
	expect(await briefings()).toHaveLength(0);

	let request = "";
	fake.appendResponses([
		({ messages }) => {
			request = JSON.stringify(messages);
			return answer("ok");
		},
	]);
	expect(await prompt("/goal --tokens 1 test", "start")).toBe("started");
	await idle();
	expect(request).toContain(job.command);
	expect(await briefings()).toHaveLength(1);
	expect(chat.userMessages().count).toBe(1);
	job.id = "job-2";
	expect(await prompt("/goal --tokens 1 test", "start")).toBe("handled");
	await expect(prompt("/goal resume")).rejects.toThrow(/budget/);
	expect(await briefings()).toHaveLength(1);
	fake.appendResponses([complete(), answer("done")]);
	await prompt("/goal resume --tokens 100k");
	await idle();
	expect(await briefings()).toHaveLength(2);
});

check(
	"co-edits tasks without starting a run or losing the turn's snapshot",
	async ({ fake, registry, chat, todo, prompt, idle, events }) => {
		fake.appendResponses([plan("in_progress"), answer("one")]);
		await prompt("start");
		await idle();
		const original = todo()!;
		const callId = original.callId!;
		const id = original.items[0]!.id!;
		expect(chat.state.tools[callId]?.todo?.items).toEqual(original.items);
		const edit = () =>
			registry.extensionCall(
				chat.id,
				TODO,
				"edit",
				{
					expectedRevision: original.actionRevision,
					changes: [{ id, step: "Run tests", description: "All suites" }, { step: "Check build" }],
				},
				"owner",
			);
		await edit();
		await vi.waitFor(() => expect(todo()?.items).toHaveLength(2));
		await expect(edit()).rejects.toThrow(/changed/);
		expect(chat.running).toBe(false);
		expect(fake.state.callCount).toBe(2);
		const edited = todo()!;
		expect(chat.state.tools[callId]?.todo?.items).toEqual(edited.items);
		fake.appendResponses([
			plan("completed"),
			tool("edit_tasks", {}),
			tool("edit_tasks", {
				expectedRevision: edited.actionRevision,
				changes: [
					{ id, status: "completed" },
					{ id: edited.items[1]!.id!, status: "in_progress" },
				],
			}),
			answer("two"),
		]);
		await prompt("continue");
		await idle();
		expect(Object.values(chat.state.tools).map((t) => t.status)).toEqual(["done", "error", "done", "done"]);
		expect(todo()?.items[0]).toMatchObject({ id, description: "All suites", status: "completed" });
		expect(todo()?.items[1]?.status).toBe("in_progress");
		expect(chat.state.tools[callId]?.todo?.items).toEqual(edited.items);
		expect(chat.state.tools[todo()!.callId!]?.todo?.items).toEqual(todo()?.items);
		expect(chat.userMessages().count).toBe(2);
		expect(events.some((e) => e.type === "reset")).toBe(false);
	},
);

check(
	"user task edits during a live goal neither answer an approval nor interrupt the run",
	async ({ fake, registry, chat, todo, goal, prompt, idle }) => {
		fake.appendResponses([plan("in_progress"), ask(), complete(), answer("done")]);
		await prompt("/goal track progress");
		await vi.waitFor(() => expect(chat.state.pendingInteractions).toHaveLength(1));
		const request = chat.state.pendingInteractions[0]!;
		await registry.extensionCall(
			chat.id,
			TODO,
			"edit",
			{
				expectedRevision: todo()!.actionRevision,
				changes: [{ step: "Check documentation" }],
			},
			"owner",
		);
		await vi.waitFor(() => expect(todo()?.items).toHaveLength(2));
		expect(goal()?.status).toBe("active");
		expect(chat.state.pendingInteractions).toEqual([request]);
		expect(fake.state.callCount).toBe(2);
		await registry.abort(chat.id);
		await idle();
		expect(todo()?.items[1]?.step).toBe("Check documentation");
	},
);

check(
	"runs goal and todo on one durable run without manufacturing user turns or resetting the client",
	async ({ fake, events, registry, chat, goal, todo, prompt, idle, action }) => {
		fake.appendResponses([
			plan("in_progress"),
			answer("checking"),
			tool("get_goal", {}),
			plan("completed"),
			complete(),
			answer("verified"),
		]);
		expect(await prompt("/goal verify the fix", "once")).toBe("started");
		await idle();
		expect(chat.state.diagnostics).toEqual([]);
		expect(goal()).toMatchObject({ objective: "verify the fix", status: "complete", turns: 2 });
		expect(todo()?.items).toEqual([{ id: expect.any(String), step: "Verify", status: "completed" }]);
		expect(chat.userMessages()).toEqual({ first: "/goal verify the fix", count: 1 });
		expect(events.filter((e) => e.type === "run_started")).toHaveLength(1);
		expect(events.filter((e) => e.type === "run_settled")).toHaveLength(1);
		expect(events.some((e) => e.type === "extension_state_changed" && e.namespace === TODO)).toBe(true);
		expect(events.some((e) => e.type === "reset")).toBe(false);
		const tokens = chat.state.items.reduce((sum, row) => {
			const u = row.kind === "assistant" && row.usage;
			return u ? sum + u.input + u.cacheWrite + u.output : sum;
		}, 0);
		expect(tokens).toBeGreaterThan(0);
		expect(goal()?.tokens).toBe(tokens);
		await prompt("/goal verify the fix", "once");
		expect(fake.state.callCount).toBe(6);
		const clear = (expectedRevision?: string) =>
			registry.extensionCall(chat.id, TODO, "clear", { expectedRevision }, "owner");
		await expect(clear("old")).rejects.toThrow(/changed/);
		await clear(todo()?.actionRevision);
		await action("clear");
		await vi.waitFor(() => {
			expect(goal()).toBeUndefined();
			expect(todo()).toBeUndefined();
		});
	},
);

check(
	"stops repeated non-progress and budgets even in a tool chain, and resumes with cumulative spend",
	async ({ fake, goal, prompt, idle, action, chat, registry, engine, events }) => {
		fake.appendResponses([tool("get_goal", {}), answer("first"), answer("second"), answer("third")]);
		await prompt("/goal --tokens 1 try");
		await idle();
		expect(goal()?.status).toBe("budget_limited");
		expect(fake.state.callCount).toBe(1);
		const used = goal()!.tokens;
		expect(engine.sessions()[chat.id]?.jobsQuiet).toBe(true);
		const { sessionPath } = await registry.clone(chat.id);
		const copy = await registry.open(sessionIdOfPath(sessionPath));
		expect(copy.state.extensionStates?.[GOAL]).toMatchObject({ status: "budget_limited", tokens: used });
		expect(await prompt("/goal status")).toBe("handled");
		expect(events.at(-1)).toMatchObject({
			type: "notification",
			message: expect.stringContaining(`${used} / 1 tokens`),
		});
		await expect(action("resume")).rejects.toThrow(/budget/);
		await action("resume", { budget: used + 500000 });
		await idle();
		expect(goal()).toMatchObject({ status: "blocked", stopReason: "stalled", turns: 4 });
		expect(goal()!.tokens).toBeGreaterThan(used);
		const old = goal()?.actionRevision;
		await action("edit", { objective: "new" });
		await expect(action("resume", {}, old)).rejects.toThrow(/changed/);
		await vi.waitFor(() => expect(goal()?.objective).toBe("new"));
		await expect(prompt("/goal replacement")).rejects.toThrow(/unfinished/);
		fake.appendResponses([complete(), answer("done")]);
		await prompt("/goal resume");
		await idle();
		expect(goal()).toMatchObject({ status: "complete", objective: "new", turns: 5 });
	},
);

check(
	"stops tool loops and prevents side effects after a model reports a blocker",
	async ({ fake, goal, prompt, idle, action, chat, todo, engine }) => {
		fake.appendResponses([
			tool("get_goal", {}),
			tool("get_goal", {}),
			tool("get_goal", {}),
			tool("update_goal", { status: "blocked" }),
			plan("completed"),
			answer("ordinary reply"),
		]);
		await prompt("/goal check a dependency");
		await idle();
		expect(goal()).toMatchObject({ status: "blocked", stopReason: "stalled" });
		expect(fake.state.callCount).toBe(3);
		await action("resume");
		await idle();
		expect(goal()).toMatchObject({ status: "blocked", stopReason: "blocked" });
		expect(todo()).toBeUndefined();
		expect(Object.values(chat.state.tools).at(-1)).toMatchObject({ name: "update_plan", status: "error" });
		expect(fake.state.callCount).toBe(5);
		await prompt("different task");
		await idle();
		expect(engine.sessions()[chat.id]?.jobsQuiet).not.toBe(true);
		expect(fake.state.callCount).toBe(6);
	},
);

check(
	"pauses on abort and gives queued input priority; never accepts a stale model completion",
	async ({ fake, registry, chat, prompt, goal, action, idle }) => {
		await registry.setPlanMode(chat.id, true);
		await expect(prompt("/goal test")).rejects.toThrow(/Plan Mode/);
		await registry.setPlanMode(chat.id, false);
		fake.appendResponses([ask(), ask(), complete(), answer("second")]);
		await prompt("/goal test");
		const parked = () => vi.waitFor(() => expect(chat.state.pendingInteractions.length).toBe(1));
		await parked();
		await expect(registry.setPlanMode(chat.id, true)).rejects.toThrow(/Pause/);
		await registry.abort(chat.id);
		await idle();
		await vi.waitFor(() => expect(goal()?.status).toBe("paused"));
		await action("resume");
		await parked();
		await prompt("unrelated");
		await registry.respond(chat.id, chat.state.pendingInteractions[0]!.id, { cancelled: true });
		await idle();
		expect(goal()?.status).toBe("paused");
		expect(Object.values(chat.state.tools).at(-1)).toMatchObject({ name: "update_goal", status: "error" });
		expect(chat.userMessages().count).toBe(3);
	},
);

check(
	"keeps a branch's todo and completed goal through edits without leaking later changes",
	async ({ fake, registry, chat, prompt, goal, todo, idle }) => {
		fake.appendResponses([
			plan("in_progress"),
			complete(),
			answer("one"),
			plan("completed"),
			answer("two"),
			answer("edited"),
		]);
		await prompt("/goal one");
		await idle();
		await prompt("two");
		await idle();
		expect(todo()?.items[0]?.status).toBe("completed");
		const second = chat.state.items.findLast((i) => i.kind === "user")!;
		await registry.editMessage(chat.id, second.id, "instead", "edit");
		await idle();
		expect(todo()?.items[0]?.status).toBe("in_progress");
		expect(goal()?.status).toBe("complete");
		const edited = chat.state.items.findLast((i) => i.kind === "user")!;
		await registry.switchBranch(chat.id, edited.id, -1);
		expect(todo()?.items[0]?.status).toBe("completed");
	},
);

check(
	"pause from the UI aborts only the active goal; failed resumes stay paused",
	async ({ fake, goal, action, prompt, chat, idle }) => {
		fake.appendResponses([ask(), answer("error", { stopReason: "error", errorMessage: "insufficient_quota" })]);
		await prompt("/goal test");
		await vi.waitFor(() => expect(chat.state.pendingInteractions).toHaveLength(1));
		await action("pause");
		await idle();
		expect(goal()).toMatchObject({ status: "paused", stopReason: "stopped" });
		expect(chat.state.pendingInteractions).toHaveLength(0);
		await prompt("/goal resume");
		await idle();
		await vi.waitFor(() => expect(goal()).toMatchObject({ status: "paused", stopReason: "quota" }));
		expect(fake.state.callCount).toBe(2);
	},
);

check(
	"pause preserves queued messages and stale UI actions cannot restart a different branch",
	async ({ fake, goal, action, registry, chat, prompt, idle }) => {
		fake.appendResponses([ask(), answer("normal response")]);
		await prompt("/goal test safe pause");
		await vi.waitFor(() => expect(chat.state.pendingInteractions).toHaveLength(1));
		await registry.prompt(chat.id, "steer", "my new request", true, [], "owner");
		await action("pause");
		await idle();
		expect(chat.state.queue.steering).toEqual(["my new request"]);
		const revision = goal()?.actionRevision;
		const { sessionPath } = await registry.clone(chat.id);
		const copy = await registry.open(sessionIdOfPath(sessionPath));
		try {
			await expect(
				registry.extensionCall(copy.id, GOAL, "resume", { expectedRevision: revision }, "owner"),
			).rejects.toThrow(/changed/);
			expect(copy.running).toBe(false);
		} finally {
			await copy.close();
		}
		await registry.sendPending(chat.id, chat.state.queue.pending!.ids[0]!, null);
		await idle();
		expect(chat.userMessages().count).toBe(2);
		expect(fake.state.callCount).toBe(2);
		expect(goal()?.status).toBe("paused");
	},
);

it("restarts with interrupted goals paused, never restarting a tool or authorizing a new model request", async () => {
	const root = mkdtempSync(join(tmpdir(), "argonium-restored-goal-"));
	const first = await fixture(root);
	try {
		first.fake.appendResponses([plan("in_progress"), ask()]);
		await first.prompt("/goal test");
		await vi.waitFor(() => expect(first.chat.state.pendingInteractions).toHaveLength(1));
	} finally {
		await first.close();
	}
	const resumed = await fixture(root, first.chat.id);
	try {
		await resumed.idle();
		expect(resumed.goal()).toMatchObject({ status: "paused", stopReason: "restored" });
		expect(resumed.todo()?.items[0]?.status).toBe("in_progress");
		expect(resumed.chat.state.pendingInteractions).toHaveLength(0);
		expect(resumed.fake.state.callCount).toBe(0);
	} finally {
		await resumed.close();
		rmSync(root, { recursive: true, force: true });
	}
}, 10000);
