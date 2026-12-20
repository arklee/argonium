import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage as answer,
	fauxToolCall as call,
	type FauxResponseFactory,
	type FauxResponseStep,
	fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { SessionRegistry } from "./sessions.ts";
import type { TodoState } from "./todo.ts";
import { TODO } from "./workflow-state.ts";

const workflow = ["update_plan", "edit_tasks", "get_goal", "update_goal"];
const use = (...calls: ReturnType<typeof call>[]) => answer(calls, { stopReason: "toolUse" });
const todo = () => call("update_plan", { plan: [{ step: "verify", status: "in_progress" }] });

async function fixture(root = mkdtempSync(join(tmpdir(), "argonium-plan-workflow-")), existing?: string) {
	if (!existing) onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	const engine = await openEngine(
		loadConfig({
			ARGONIUM_HOME: join(root, "gateway"),
			ARGONIUM_CWD: root,
			ARGONIUM_FAUX: "1",
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_EXTERNAL_AGENTS: "off",
		}),
	);
	const provider = "plan-test";
	const fake = fauxProvider({ provider, models: [{ id: "test" }] });
	engine.models.models.setProvider(fake.provider);
	const registry = new SessionRegistry(
		engine,
		() => {},
		() => {},
	);
	const chat = existing ? await registry.open(existing) : await registry.create(root);
	const id = chat.id;
	await registry.update(id, (record) => {
		record.name = "plan";
	});
	await engine.setModel(id, { provider, modelId: "test" }, "off", "temporary");
	engine.start();
	const requests: { tools: string[]; system: string; history: string[] }[] = [];
	const record = ({ messages }: Parameters<FauxResponseFactory>[0]) => {
		requests.push({
			tools: getCurrentTools(messages).map((t) => t.name),
			system: getCurrentSystemPrompt(messages),
			history: messages.map((m) => JSON.stringify(m)),
		});
	};
	return {
		engine,
		fake,
		registry,
		id,
		root,
		requests,
		chat,
		path: engine.planMode(id).planPath,
		async send(...steps: FauxResponseStep[]) {
			fake.appendResponses(
				steps.map(
					(step): FauxResponseFactory =>
						(...args) => {
							record(args[0]);
							return typeof step === "function" ? step(...args) : step;
						},
				),
			);
			await registry.prompt(id, crypto.randomUUID(), "inspect", false);
			await chat.conversation.waitForIdle(context);
			await vi.waitFor(() => expect(chat.running).toBe(false));
			return requests.at(-1)!;
		},
		async close() {
			await chat.close();
			await engine.close();
		},
	};
}

it("keeps inherited research read-only when resumed after approval and a gateway restart", async () => {
	const first = await fixture();
	const { id, root, path } = first;
	let worker: string;
	try {
		await first.engine.setPlanMode(id, true);
		const done = first.send(
			use(call("write", { path, content: "approved" })),
			use(call("Agent", { prompt: "inspect", inherit_context: true, run_in_background: false })),
			answer("initial research"),
			use(call("exit_plan_mode", {})),
			answer("approved"),
		);
		await vi.waitFor(() => expect(first.engine.approvals(id)[0]?.plan?.plan).toBe("approved"), { timeout: 5000 });
		await first.engine.answerQuestion(first.engine.approvals(id)[0]!.taskId, { plan: "implement" });
		await done;
		worker = first.engine.subagents.list(id)[0]!.id;
	} finally {
		await first.close();
	}
	const { engine, fake, close, registry } = await fixture(root, id);
	try {
		expect(engine.planMode(id).active).toBe(false);
		await registry.setPermissionMode(id, "full-access");
		let tools: string[] = [];
		fake.appendResponses([
			({ messages }) => {
				tools = getCurrentTools(messages).map((tool) => tool.name);
				return use(call("write", { path: "late", content: "bad" }), call("write", { path, content: "bad" }));
			},
			answer("second report"),
		]);
		expect(await engine.subagents.steer(id, worker, "check again", "restart")).toBe("resumed");
		await engine.subagents.settled(id, worker, "output");
		expect(engine.subagents.find(id, worker)).toMatchObject({
			round: 2,
			readOnly: true,
			inheritContext: true,
			status: "completed",
			result: "second report",
		});
		expect(tools).toContain("read");
		expect(tools).not.toContain("write");
		expect(readFileSync(path, "utf8")).toBe("approved");
		expect(existsSync(join(root, "late"))).toBe(false);
	} finally {
		await close();
	}
}, 15000);

it("keeps legacy status updates on one list and replaces only finished work without a revision", async () => {
	const { send, close, registry, id, chat } = await fixture();
	const state = () => chat.state.extensionStates?.[TODO] as TodoState;
	const update = (step: string, status: string) => use(call("update_plan", { plan: [{ step, status }] }));
	try {
		await send(update("verify", "failed"), answer("failed"));
		const failed = state();
		await expect(
			registry.extensionCall(id, TODO, "clear", { expectedRevision: failed.actionRevision }, "owner"),
		).rejects.toThrow(/completed/);
		await send(update("another", "pending"), answer("blocked"));
		expect(state()).toEqual(failed);
		const finished = await send(update("verify", "skipped"), answer("skipped"));
		expect(finished.system).not.toContain("<task_updates>");
		expect(state().listId).toBe(failed.listId);
		expect(state().items[0]).toMatchObject({ id: failed.items[0]!.id, status: "skipped" });
		const skipped = state();
		await send(use(call("edit_tasks", { resume: true })), answer("nothing left"));
		expect(state()).toEqual(skipped);
		await send(update("another", "skipped"), answer("replaced"));
		expect(state().listId).not.toBe(failed.listId);
		await registry.extensionCall(id, TODO, "clear", { expectedRevision: state().actionRevision }, "owner");
		await vi.waitFor(() => expect(state()).toBeUndefined());
	} finally {
		await close();
	}
}, 15000);

it("rejects stale workflow calls, preserving user edits and replaying mode changes at their original position", async () => {
	const { engine, id, send, close, registry, chat, requests } = await fixture();
	try {
		const normal = await send(use(todo()), answer("ready"));
		expect(normal.tools).not.toContain("exit_plan_mode");
		const state = () => chat.state.extensionStates?.[TODO] as TodoState;
		await registry.extensionCall(
			id,
			TODO,
			"edit",
			{
				expectedRevision: state().actionRevision,
				changes: [{ step: "user addition" }],
			},
			"owner",
		);
		await vi.waitFor(() => expect(state().userEdited).toBe(true));
		const edited = state();
		const plan = await send(async () => {
			await engine.setPlanMode(id, true);
			return use(todo(), call("edit_tasks", {}), call("get_goal", {}), call("update_goal", { status: "complete" }));
		}, answer("planning"));
		expect(plan.tools).toContain("exit_plan_mode");
		for (const name of workflow) expect(plan.tools).not.toContain(name);
		expect(plan.system).not.toMatch(/Use update_plan|<task_updates>/);
		expect(state()).toEqual(edited);
		for (const tool of Object.values(chat.state.tools).slice(-4)) expect(tool.status).toBe("error");
		await engine.setPlanMode(id, false);
		const resumed = await send(answer("resume"));
		expect(resumed.tools.toSorted()).toEqual(normal.tools.toSorted());
		expect(resumed.system).toContain("Use update_plan");
		expect(resumed.system).toContain("<task_updates>");
		for (const before of requests.slice(0, -1))
			expect(resumed.history.slice(0, before.history.length)).toEqual(before.history);
	} finally {
		await close();
	}
}, 15000);

it("rejects approval of changed bytes and restores workflow tools only after approval in Code Mode", async () => {
	const { engine, id, send, close, path, requests } = await fixture();
	try {
		engine.settings.update({ argon: { codemode: "only" } });
		await engine.setPlanMode(id, true);
		const done = send(
			use(call("codemode", { code: `await tools.write({path:${JSON.stringify(path)},content:"proposal"})` })),
			use(call("exit_plan_mode", {})),
			answer("approved"),
		);
		await vi.waitFor(() => expect(engine.approvals(id)[0]?.plan?.plan).toBe("proposal"), { timeout: 5000 });
		const task = engine.approvals(id)[0]!.taskId;
		writeFileSync(path, "different");
		await expect(engine.answerQuestion(task, { plan: "implement" })).rejects.toThrow(/changed/);
		expect(engine.planMode(id).active).toBe(true);
		writeFileSync(path, "proposal");
		expect(await engine.answerQuestion(task, { plan: "implement" })).toMatchObject({ result: "delivered" });
		const after = await done;
		expect(requests[0]!.system).toContain("write(args:");
		expect(requests[0]!.system).not.toContain("Use update_plan");
		expect(after.tools).not.toContain("exit_plan_mode");
		expect(after.tools).toEqual(expect.arrayContaining(["update_plan", "edit_tasks"]));
		expect(after.tools).not.toContain("get_goal");
		expect(after.tools).not.toContain("update_goal");
		expect(after.system).toContain("Use update_plan");
	} finally {
		await close();
	}
}, 15000);

it("withdraws write access from an already running worker without granting the plan exception", async () => {
	const { engine, id, send, close, path, requests } = await fixture();
	try {
		await send(
			use(call("Agent", { prompt: "inspect", run_in_background: false })),
			async () => {
				await engine.setPlanMode(id, true);
				return use(call("write", { path, content: "child" }));
			},
			answer("report"),
			answer("done"),
		);
		expect(requests[1]?.tools).toContain("write");
		expect(requests[2]?.tools).not.toContain("write");
		expect(requests[2]?.system).toContain("Read-only research");
		expect(requests[2]?.system).not.toContain("exit_plan_mode");
		expect(existsSync(path)).toBe(false);
		const agent = engine.subagents.list(id)[0]!;
		await expect(engine.subagents.steer(id, agent.id, "continue", "resume")).rejects.toThrow(/read-only/);
	} finally {
		await close();
	}
}, 15000);

it.each(["Explore", "general-purpose"])(
	"isolates %s research with and without a fork, even after exit",
	async (type) => {
		const { engine, id, send, close, path, root, requests } = await fixture();
		try {
			engine.settings.update({ argon: { codemode: true } });
			for (const inherit of [false, true]) {
				await engine.setPlanMode(id, true);
				await send(use(call("write", { path, content: "parent" })), answer("ready"));
				const start = requests.length;
				await send(
					use(
						call("Agent", {
							subagent_type: type,
							inherit_context: inherit,
							run_in_background: false,
							prompt: "inspect",
						}),
					),
					use(call("write", { path, content: "child" })),
					async () => {
						await engine.setPlanMode(id, false);
						return use(
							call("write", { path: "late", content: "bad" }),
							call("codemode", {
								code: `await tools.write({path:"nested",content:"bad"})`,
							}),
						);
					},
					answer("report"),
					answer("done"),
				);
				expect(engine.subagents.list(id).at(-1)).toMatchObject({ inheritContext: inherit, readOnly: true });
				expect(requests).toHaveLength(start + 5);
				for (const child of requests.slice(start + 1, start + 4)) {
					expect(child.system).toContain("Only read:");
					expect(child.system).not.toMatch(/<plan_mode>|exit_plan_mode|Use update_plan|write\(args:/);
					for (const name of [...workflow, "ask", "Agent", "write", "edit", "apply_patch", "exit_plan_mode"])
						expect(child.tools).not.toContain(name);
				}
				expect(readFileSync(path, "utf8")).toBe("parent");
				for (const name of ["late", "nested"]) expect(existsSync(join(root, name))).toBe(false);
			}
		} finally {
			await close();
		}
	},
	20000,
);
