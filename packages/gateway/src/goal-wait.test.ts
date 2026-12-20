import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { GoalState, SessionEvent } from "@argonium/shared";
import {
	fauxAssistantMessage as answer,
	type FauxResponseFactory,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
	getCurrentSystemMessage,
	getCurrentSystemPrompt,
	getCurrentTools,
} from "@earendil-works/pi-ai/utils/transcript";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { decideBoundary } from "./goal.ts";
import { JOB_ENTRY } from "./project.ts";
import { SessionRegistry } from "./sessions.ts";
import { GOAL, type Workflow } from "./workflow-state.ts";

it("pauses on report timeout without spending another turn or recording a stall", () => {
	const waiting = [{ kind: "agent" as const, id: "worker", round: 2 }];
	const state: Workflow = {
		goal: { status: "active", objective: "task", tokens: 10, turns: 1, actionRevision: "a" },
		run: { submission: 1 as never, meter: 0, since: 0, attempt: 1, rounds: 0, stalled: 2, background: waiting },
	};
	const answer = { kind: "answer" as const, waiting };
	expect(decideBoundary(state, answer, [], false)).toBe("wait");
	expect(state.run).toMatchObject({ rounds: 0, stalled: 2 });
	expect(decideBoundary(state, answer, [], true)).toBeNull();
	expect(state.run).toBeUndefined();
	expect(state.goal).toMatchObject({ status: "paused", stopReason: "wait_timeout", turns: 1, tokens: 10 });
});

async function fixture() {
	const root = mkdtempSync(join(tmpdir(), "argonium-goal-wait-"));
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	const engine = await openEngine(
		loadConfig({
			ARGONIUM_HOME: join(root, "gateway"),
			ARGONIUM_CWD: root,
			ARGONIUM_FAUX: "1",
			ARGONIUM_PERMISSION: "auto",
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_EXTERNAL_AGENTS: "off",
		}),
	);
	onTestFinished(() => engine.close());
	const fake = fauxProvider({ provider: "goal-wait", models: [{ id: "test" }] });
	engine.models.models.setProvider(fake.provider);
	const events: SessionEvent[] = [];
	const registry = new SessionRegistry(
		engine,
		({ event }) => events.push(event),
		() => {},
	);
	const chat = await registry.create(root);
	onTestFinished(() => chat.close());
	const id = chat.id;
	await registry.update(id, (record) => {
		record.name = "work";
	});
	await engine.setModel(id, { provider: "goal-wait", modelId: "test" }, "off", "temporary");
	const goal = () => chat.state.extensionStates?.[GOAL] as GoalState | undefined;
	engine.start();
	return { root, engine, fake, chat, id, registry, goal, events };
}

it.each([false, "only"] as const)(
	"limits goal tools to active work and restores ordinary tools after reporting (codemode: %s)",
	async (codemode) => {
		const { engine, fake, registry, chat, id, goal } = await fixture();
		engine.settings.update({ argon: { codemode } });
		const requests: {
			tools: string[];
			system: string;
			sections?: Record<string, string | null>;
			bash?: unknown;
			history: string[];
		}[] = [];
		const respond: FauxResponseFactory = ({ messages }) => {
			const tools = getCurrentTools(messages);
			requests.push({
				tools: tools.map((t) => t.name),
				system: getCurrentSystemPrompt(messages),
				sections: getCurrentSystemMessage(messages)?.sections,
				bash: tools.find((t) => t.name === "bash")?.parameters,
				history: messages.map((m) => JSON.stringify(m)),
			});
			if (requests.length === 2)
				return answer(fauxToolCall("update_goal", { status: "complete" }), { stopReason: "toolUse" });
			if (requests.length === 4) return answer(fauxToolCall("get_goal", {}), { stopReason: "toolUse" });
			return answer("ok");
		};
		fake.appendResponses(Array.from({ length: 5 }, () => respond));
		for (const text of ["ordinary", "/goal finish", "different request"]) {
			await registry.prompt(id, crypto.randomUUID(), text, false);
			await chat.conversation.waitForIdle(context);
			await vi.waitFor(() => expect(chat.running).toBe(false));
		}
		expect(goal()?.status).toBe("complete");
		expect(requests).toHaveLength(5);
		const [ordinary, active, report, again] = requests;
		for (const name of ["get_goal", "update_goal"]) {
			expect(ordinary!.tools).not.toContain(name);
			expect(active!.tools).toContain(name);
			expect(again!.tools).not.toContain(name);
		}
		expect(JSON.stringify(ordinary)).not.toContain("goal_wait");
		expect(codemode ? active!.system : JSON.stringify(active!.bash)).toContain("goal_wait");
		expect(report!.tools).toEqual([]);
		expect(report!.system).not.toMatch(/<codemode>|Use update_plan/);
		expect(again!.tools.toSorted()).toEqual(ordinary!.tools.toSorted());
		// Restored sections can move to the end; compare their contents, not insertion order.
		expect(again!.sections).toEqual(ordinary!.sections);
		expect(Object.values(chat.state.tools).at(-1)).toMatchObject({ name: "get_goal", status: "error" });
		for (const request of requests.slice(0, -1))
			expect(requests.at(-1)!.history.slice(0, request.history.length)).toEqual(request.history);
	},
	15000,
);

it.each([
	{ pause: false, scenario: "continues the same goal once with the passive report" },
	{ pause: true, scenario: "does not wake a paused goal for a late report" },
])(
	"waits for background Explore and $scenario",
	async ({ pause }) => {
		const { fake, chat, id, registry, goal, events } = await fixture();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		onTestFinished(() => release());
		const report = `explored-${crypto.randomUUID()}`;
		const requests: string[] = [];
		let children = 0;
		// The child and the parent's first post-tool request can arrive in either order.
		const respond: FauxResponseFactory = async ({ messages }) => {
			if (getCurrentSystemPrompt(messages).includes("You are a subagent.")) {
				children++;
				await gate;
				return answer(report);
			}
			requests.push(JSON.stringify(messages));
			if (requests.length === 1) {
				return answer(fauxToolCall("Agent", { subagent_type: "Explore", prompt: "Inspect the fixture" }), {
					stopReason: "toolUse",
				});
			}
			if (requests.length === 2) return answer("Waiting for Explore");
			if (requests.length === 3)
				return answer(fauxToolCall("update_goal", { status: "complete" }), { stopReason: "toolUse" });
			return answer("Inspection verified");
		};
		fake.appendResponses(Array.from({ length: 5 }, () => respond));
		expect(await registry.prompt(id, "start", "/goal inspect the fixture", false)).toBe("started");
		await vi.waitFor(
			() => {
				expect(children).toBe(1);
				expect(JSON.stringify(chat.state.items)).toContain("Waiting for Explore");
			},
			{ timeout: 3000 },
		);
		await delay(200);
		expect(requests).toHaveLength(2);
		expect(goal()).toMatchObject({ status: "active", turns: 1 });
		expect(chat.running).toBe(true);
		if (pause) {
			await registry.extensionCall(id, GOAL, "pause", { expectedRevision: goal()?.actionRevision }, "owner");
			await vi.waitFor(() => expect(goal()?.status).toBe("paused"));
		}
		release();
		if (pause) {
			await vi.waitFor(
				async () => {
					const { entries } = await chat.conversation.context(context);
					expect(JSON.stringify(entries)).toContain(report);
				},
				{ timeout: 3000 },
			);
			await delay(200);
			expect(requests).toHaveLength(2);
			expect(goal()?.status).toBe("paused");
			expect(chat.state.subagents?.[0]?.delivery).toBe("held");
		} else {
			await vi.waitFor(() => expect(requests).toHaveLength(4), { timeout: 3000 });
			expect(requests[2]).toContain(report);
		}
		await vi.waitFor(() => expect(chat.running).toBe(false));
		if (!pause) {
			expect(goal()).toMatchObject({ objective: "inspect the fixture", status: "complete", turns: 2 });
			expect(chat.state.subagents?.[0]?.delivery).toBe("delivered");
			expect(JSON.stringify(chat.state.items.findLast((item) => item.kind === "assistant"))).toContain(
				"Inspection verified",
			);
		}
		expect(fake.state.callCount).toBe(pause ? 3 : 5);
		expect(chat.userMessages().count).toBe(1);
		expect(events.filter((event) => event.type === "run_started")).toHaveLength(1);
		expect(events.filter((event) => event.type === "run_settled")).toHaveLength(1);
	},
	15000,
);

it.skipIf(process.platform === "win32").each(["notify", "interrupt", "budget", "collect", "service"])(
	"handles a goal command without spinning or starting an unmetered reply: %s",
	async (mode) => {
		const { root, engine, fake, chat, id, registry, goal } = await fixture();
		const output = crypto.randomUUID();
		const requests: string[] = [];
		const respond: FauxResponseFactory = ({ messages }) => {
			requests.push(JSON.stringify(messages));
			if (requests.length === 1)
				return answer(
					fauxToolCall("bash", {
						command: "while [ ! -f ready ]; do sleep .05; done; cat ready",
						...(mode === "collect" ? { timeout: 1 } : { run_in_background: true, goal_wait: mode !== "service" }),
					}),
					{ stopReason: "toolUse" },
				);
			if (requests.length === 2) return answer("Waiting for command");
			if (mode === "interrupt") return answer("New request");
			if (requests.length === 3)
				return answer(fauxToolCall("update_goal", { status: "complete" }), { stopReason: "toolUse" });
			return answer("Done");
		};
		fake.appendResponses(Array.from({ length: 5 }, () => respond));
		await registry.prompt(id, "start", mode === "budget" ? "/goal --tokens 1 inspect" : "/goal inspect", false);
		await vi.waitFor(() => expect(engine.jobs.list(id)[0]?.background).toBe(true), { timeout: 5000 });
		if (mode === "notify" || mode === "interrupt") {
			await vi.waitFor(() => expect(JSON.stringify(chat.state.items)).toContain("Waiting for command"));
			await delay(100);
			expect(requests).toHaveLength(2);
			expect(goal()).toMatchObject({ status: "active", turns: 1 });
			if (mode === "interrupt") {
				await registry.prompt(id, "user", "different question", false);
				await vi.waitFor(() => expect(goal()?.status).toBe("paused"));
				await vi.waitFor(() => expect(requests[2]).toContain("different question"));
				expect(getCurrentSystemPrompt(JSON.parse(requests[2]!))).not.toContain("<goal>");
			}
		} else {
			await vi.waitFor(() => expect(chat.running).toBe(false));
			expect(goal()?.status).toBe(mode === "budget" ? "budget_limited" : "complete");
		}
		writeFileSync(join(root, "ready"), output);
		await engine.jobs.wait(engine.jobs.list(id)[0]!.id, 3000);
		await vi.waitFor(() => expect(chat.running).toBe(false));
		if (mode === "notify") {
			expect(requests[2]).toContain(output);
			expect(goal()).toMatchObject({ status: "complete", turns: 2 });
		}
		if (mode === "budget" || mode === "interrupt") {
			await vi.waitFor(async () =>
				expect(JSON.stringify((await chat.conversation.context(context)).entries)).toContain(output),
			);
			expect(goal()?.status).toBe(mode === "budget" ? "budget_limited" : "paused");
		}
		expect(requests).toHaveLength(mode === "budget" ? 1 : mode === "interrupt" ? 3 : 4);
		expect(chat.userMessages().count).toBe(mode === "interrupt" ? 2 : 1);
	},
	15000,
);

it.skipIf(process.platform === "win32")(
	"waits for each nested command without adopting unrelated or stale notices",
	async () => {
		const { root, engine, fake, chat, id, registry, goal } = await fixture();
		engine.settings.update({ argon: { codemode: "only" } });
		const first = crypto.randomUUID();
		const second = crypto.randomUUID();
		const requests: string[] = [];
		const respond: FauxResponseFactory = ({ messages }) => {
			requests.push(JSON.stringify(messages));
			if (requests.length === 1)
				return answer(
					fauxToolCall("codemode", {
						code: `return await Promise.all(["first","second"].map(file => tools.bash({
					command: "while [ ! -f "+file+" ]; do sleep .05; done; cat "+file, run_in_background: true, goal_wait: true
				})))`,
					}),
					{ stopReason: "toolUse" },
				);
			if (requests.length < 4) return answer(`Awaiting report ${requests.length - 1}`);
			if (requests.length === 4)
				return answer(fauxToolCall("update_goal", { status: "complete" }), { stopReason: "toolUse" });
			return answer("Verified both");
		};
		fake.appendResponses(Array.from({ length: 5 }, () => respond));
		await registry.prompt(id, "start", "/goal verify both", false);
		for (const [index, file, output] of [
			[1, "first", first],
			[2, "second", second],
		] as const) {
			await vi.waitFor(() => expect(JSON.stringify(chat.state.items)).toContain(`Awaiting report ${index}`), {
				timeout: 5000,
			});
			const stale = engine.jobs.list(id).find((job) => job.end)?.id ?? "unrelated";
			await chat.conversation.submit(
				{
					type: "write",
					entry: {
						kind: JOB_ENTRY,
						data: { jobId: stale },
						model: [{ role: "user", content: [{ type: "text", text: "Other notice" }], timestamp: Date.now() }],
					},
				},
				context,
			);
			await delay(100);
			expect(requests).toHaveLength(index + 1);
			expect(goal()?.turns).toBe(index);
			writeFileSync(join(root, file), output);
			await vi.waitFor(() => expect(requests[index + 1]).toContain(output));
		}
		await vi.waitFor(() => expect(chat.running).toBe(false));
		expect(goal()).toMatchObject({ status: "complete", turns: 3 });
		expect(requests).toHaveLength(5);
	},
	15000,
);
