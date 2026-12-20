import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as answer, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { InboxState } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { policyFor } from "./exec/policy.ts";
import { JOB_ENTRY } from "./project.ts";
import { SessionRegistry } from "./sessions.ts";

async function fixture() {
	const root = mkdtempSync(join(tmpdir(), "argonium-job-branch-"));
	const engine = await openEngine(
		loadConfig({
			ARGONIUM_HOME: join(root, "home"),
			ARGONIUM_CWD: root,
			ARGONIUM_FAUX: "1",
			ARGONIUM_FAUX_TPS: "800",
			ARGONIUM_EXTERNAL_AGENTS: "off",
			ARGONIUM_PERMISSION: "auto",
			ARGONIUM_SANDBOX: "off",
		}),
	);
	const registry = new SessionRegistry(
		engine,
		() => {},
		() => {},
	);
	const session = await registry.create(root);
	return { root, engine, registry, session, id: session.id };
}

it.skipIf(process.platform === "win32").each([
	["idle", "steer"],
	["explicit wake", "notify"],
	["stop then new question", "notify"],
	["during another question", "steer"],
] as const)(
	"delivers a late background result only to its intended run: %s",
	async (scenario, completion) => {
		const { root, engine, registry, session, id } = await fixture();
		const assistants = () => session.state.items.filter((item) => item.kind === "assistant");
		const busy = scenario === "during another question";
		const wake = scenario === "explicit wake";
		try {
			const args = {
				command: "while [ ! -f finish ]; do sleep .05; done; cat finish",
				run_in_background: true,
				...(completion === "notify" && { wake_on_completion: true }),
			};
			await registry.prompt(id, "start", `!!bash ${JSON.stringify(args)}`, false);
			await vi.waitFor(
				() => {
					expect(session.state.jobs?.some((job) => job.background)).toBe(true);
					expect(session.running).toBe(false);
				},
				{ timeout: 5000 },
			);
			const job = session.state.jobs!.find((job) => job.background)!;
			expect(job.completion).toBe(completion);
			if (busy || scenario === "stop then new question") {
				await registry.prompt(id, "other", "!while [ ! -f release ]; do sleep .05; done; echo fresh", false);
				await vi.waitFor(() => expect(Object.values(session.state.tools).at(-1)?.status).toBe("running"));
				if (!busy) {
					await registry.abort(id);
					await vi.waitFor(() => expect(session.running).toBe(false));
					await registry.prompt(id, "new", "different question", false);
					await vi.waitFor(() => {
						expect(session.state.items.findLast((item) => item.kind === "user")?.text).toBe("different question");
						expect(session.running).toBe(false);
					});
					expect(engine.sessions()[id]?.jobsQuiet).not.toBe(true);
				}
			}

			// Observe the delivery boundary, not just process exit. A job_output wait here
			// would suppress the very notification under test.
			const before = assistants().length;
			const notice = () =>
				session.state.items.find(
					(item): item is Extract<typeof item, { kind: "notice" }> =>
						item.kind === "notice" && item.title.includes(job.id),
				);
			writeFileSync(join(root, "finish"), "late-result");
			if (busy) {
				await vi.waitFor(async () => {
					const inbox = (await engine.branchViews(id))[0]!.view.docs["pi.inbox"] as InboxState;
					const queued = inbox.items.find((item) => item.entry?.kind === JOB_ENTRY);
					expect(queued || notice()).toBeDefined();
					if (queued) expect(queued.mode).toBe("write");
				});
				writeFileSync(join(root, "release"), "ok");
			}
			await vi.waitFor(
				() => {
					expect(notice()).toBeDefined();
					expect(session.state.jobs?.find((entry) => entry.id === job.id)?.exitCode).toBe(0);
					expect(assistants()).toHaveLength(before + (busy || wake ? 1 : 0));
					expect(session.running).toBe(false);
				},
				{ timeout: 4000 },
			);
			const replies = JSON.stringify(assistants().slice(before));
			expect(replies.includes("late-result")).toBe(wake);
			expect(notice()?.shell?.toolCallId).toBe(job.toolCallId);
			if (busy) expect(replies).toContain("fresh");
			if (!wake) {
				expect(notice()?.shell?.passive).toBe(true);
				const entries = (await session.conversation.context(context)).entries;
				expect(entries.filter((e) => e.kind === JOB_ENTRY).flatMap((e) => e.model ?? [])).toEqual([]);
				expect(engine.jobs.read(job.id)?.text).toBe("late-result");
			}
		} finally {
			writeFileSync(join(root, "release"), "ok");
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32").each(["tool round", "final answer"])(
	"ordinary background completion during the same reply: %s",
	async (when) => {
		const { root, engine, registry, session, id } = await fixture();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		try {
			const fake = fauxProvider({ provider: "jobs", models: [{ id: "test" }] });
			engine.models.models.setProvider(fake.provider);
			await registry.update(id, (record) => {
				record.name = "work";
			});
			await engine.setModel(id, { provider: "jobs", modelId: "test" }, "off", "temporary");
			const duringTool = when === "tool round";
			const finals: string[] = [];
			fake.appendResponses([
				answer(
					fauxToolCall("bash", {
						command: "while [ ! -f finish ]; do sleep .05; done; cat finish",
						run_in_background: true,
					}),
					{ stopReason: "toolUse" },
				),
				...(duringTool
					? [
							answer(
								fauxToolCall("bash", {
									command: "while [ ! -f release ]; do sleep .05; done",
								}),
								{ stopReason: "toolUse" },
							),
						]
					: []),
				async ({ messages }) => {
					finals.push(JSON.stringify(messages));
					await gate;
					return answer("finished");
				},
				answer("unwanted follow-up"),
			]);
			await registry.prompt(id, "start", "work", false);
			await vi.waitFor(
				() => {
					expect(session.state.jobs?.some((job) => job.completion === "steer")).toBe(true);
					if (duringTool)
						expect(Object.values(session.state.tools).at(-1)?.args).toMatchObject({
							command: expect.stringContaining("release"),
						});
					else expect(finals).toHaveLength(1);
				},
				{ timeout: 5000 },
			);
			writeFileSync(join(root, "finish"), "command-output");
			await vi.waitFor(async () => {
				const view = (await engine.branchViews(id))[0]!.view;
				if (duringTool) expect((view.docs["pi.inbox"] as InboxState).items[0]?.mode).toBe("write");
				else expect(view.entries.some((entry) => entry.kind === JOB_ENTRY && !entry.model)).toBe(true);
			});
			writeFileSync(join(root, "release"), "done");
			release();
			await vi.waitFor(() => expect(session.running).toBe(false));
			expect(finals[0]?.includes("command-output")).toBe(duringTool);
			expect(session.state.items.filter((item) => item.kind === "assistant")).toHaveLength(duringTool ? 3 : 2);
		} finally {
			release();
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32")(
	"yielded checks update their processes, not the inbox, and the next user request sees uncollected exits once",
	async () => {
		const { root, engine, registry, session, id } = await fixture();
		try {
			engine.settings.update({ argon: { codemode: "only" } });
			const code = `
				const jobs = await Promise.all([0, 7, 0].map(exit => tools.bash({
					command: "while [ ! -f finish ]; do sleep .05; done; echo trailing; exit " + exit, timeout: 1
				})));
				return jobs.map(job => job.completion).join(",");
			`;
			await registry.prompt(id, "start", `!!codemode ${JSON.stringify({ code })}`, false);
			await vi.waitFor(() => expect(session.running).toBe(false), { timeout: 7000 });
			const script = Object.values(session.state.tools).find((tool) => tool.name === "codemode");
			expect(script?.output).toContain("collect,collect,collect");
			const before = session.state.items.map((item) => item.id);
			writeFileSync(join(root, "finish"), "ok");
			await vi.waitFor(() => {
				const ended = session.state.jobs?.filter((job) => job.endedAt);
				expect(ended?.map((job) => job.exitCode).sort()).toEqual([0, 0, 7]);
			});
			expect(session.running).toBe(false);
			expect(session.state.items.map((item) => item.id)).toEqual(before);
			const entries = async () => (await session.conversation.context(context)).entries;
			expect((await entries()).some((entry) => entry.kind === JOB_ENTRY)).toBe(false);
			const failed = engine.jobs.list(id).find((job) => job.end?.kind === "exited" && job.end.exitCode === 7)!;
			expect(failed.uncollected).toBe(true);
			for (const key of ["one", "two"]) {
				await registry.prompt(id, key, "check status", false);
				await vi.waitFor(() => expect(session.running).toBe(false));
			}
			const briefs = (await entries()).filter((entry) => entry.kind === "argonium.job-briefing");
			expect(briefs).toHaveLength(1);
			expect(JSON.stringify(briefs)).toContain(`${failed.id} [exit code: 7] uncollected`);
			expect(engine.jobs.read(failed.id)?.text).toBe("trailing\n");
		} finally {
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32").each([
	["steer", false],
	["steer", true],
	["write", false],
	["write", true],
] as const)(
	"Code Mode reclaims a queued %s without replaying output (has another notice: %s)",
	async (mode, batch) => {
		const { root, engine, registry, session, id } = await fixture();
		const policy = policyFor({ cwd: root, home: join(root, "home"), mode: "workspace-write" });
		try {
			engine.settings.update({ argon: { codemode: true } });
			const code = `
				const job = await tools.bash({
					command: "while [ ! -f ready ]; do sleep .05; done; echo reclaimed; exit 6",
					run_in_background: true${mode === "steer" ? ", wake_on_completion: true" : ""}
				});
				await tools.bash({ command: "touch ready; while [ ! -f collect ]; do sleep .05; done" });
				const first = await tools.job_output({ job_id: job.jobId });
				const second = await tools.job_output({ job_id: job.jobId });
				return first + "|" + second;
			`;
			await registry.prompt(id, "start", `!!codemode ${JSON.stringify({ code })}`, false);
			const queued = async () => {
				const inbox = (await engine.branchViews(id))[0]?.view.docs["pi.inbox"] as InboxState;
				const item = inbox.items.find((item) => item.mode === mode && item.entry?.kind === JOB_ENTRY);
				return item?.mode === "write" ? (item.entry.data as { jobIds: string[] }).jobIds : item?.content;
			};
			await vi.waitFor(async () => expect(await queued()).toHaveLength(1), { timeout: 5000 });
			if (batch) {
				const launch = engine.jobs.list(id).find((job) => job.background)!;
				const other = engine.jobs.start({
					command: "echo separate",
					callId: "other-call",
					policy,
					sessionId: id,
					cwd: root,
					branch: session.conversation.id,
				});
				engine.jobs.markBackground(other.id, launch.completion!, false, launch.submission);
				await vi.waitFor(async () => expect(await queued()).toHaveLength(2));
			}
			writeFileSync(join(root, "collect"), "ok");
			await vi.waitFor(() => expect(session.running).toBe(false), { timeout: 5000 });
			const script = Object.values(session.state.tools).find((tool) => tool.name === "codemode");
			expect(script?.output).toContain("reclaimed\n[exit code: 6]|[exit code: 6]");
			const notices = session.state.items.filter((item) => item.kind === "notice");
			expect(notices).toHaveLength(batch ? 1 : 0);
			if (batch) {
				expect(notices[0]?.text).toContain("separate");
				expect(notices[0]?.shell?.toolCallId).toBe("other-call");
				expect(notices[0]?.shell?.additional).toEqual([]);
			}
			expect(await queued()).toBeUndefined();
		} finally {
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32")(
	"a subagent's background command cannot wake the parent or be collected through its tools",
	async () => {
		const { root, engine, registry, session, id } = await fixture();
		try {
			const command = "while [ ! -f finish ]; do sleep .05; done; echo child";
			const prompt = `!!bash ${JSON.stringify({ command, run_in_background: true })}`;
			await registry.prompt(id, "start", `!!Agent ${JSON.stringify({ prompt, run_in_background: false })}`, false);
			await vi.waitFor(() => expect(session.running).toBe(false), { timeout: 7000 });
			const job = engine.jobs.list(id).find((job) => job.command === command)!;
			expect(job).toMatchObject({ completion: "collect", background: true });
			expect(job.owner).not.toBe(String(session.conversation.id));
			writeFileSync(join(root, "finish"), "ok");
			await engine.jobs.wait(job.id, 3000);
			expect(session.jobBriefing()).toBeUndefined();
			await registry.prompt(id, "check", `!!job_output ${JSON.stringify({ job_id: job.id })}`, false);
			await vi.waitFor(() => expect(session.running).toBe(false));
			const result = Object.values(session.state.tools).find((tool) => tool.name === "job_output");
			expect(result?.output).toContain("No job");
			expect(engine.jobs.get(job.id)?.uncollected).toBe(true);
			expect(session.state.items.some((item) => item.kind === "notice" && item.title.includes(job.id))).toBe(false);
		} finally {
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32")(
	"an inactive branch receives a job notice without waking either branch",
	async () => {
		const { root, engine, registry, session, id } = await fixture();
		const original = session.conversation.id;
		try {
			const command = "while [ ! -f finish ]; do sleep .05; done; echo branch-result";
			await registry.prompt(id, "one", `!!bash ${JSON.stringify({ command, run_in_background: true })}`, false);
			await vi.waitFor(
				() => {
					expect(session.state.jobs?.some((job) => job.background)).toBe(true);
					expect(session.running).toBe(false);
				},
				{ timeout: 5000 },
			);
			const question = session.state.items.find((i) => i.kind === "user")!;
			await registry.editMessage(id, question.id, "private revision", "two");
			await vi.waitFor(() => {
				expect(session.state.items.some((i) => i.kind === "assistant")).toBe(true);
				expect(session.running).toBe(false);
			});
			const revision = session.state.items.find((i) => i.kind === "user")!;
			const count = session.state.items.length;
			writeFileSync(join(root, "finish"), "ok");
			await vi.waitFor(
				async () => {
					const previous = (await engine.branchViews(id)).find((v) => v.conversationId === original);
					expect(previous?.view.entries.some((e) => e.kind === JOB_ENTRY)).toBe(true);
				},
				{ timeout: 4000 },
			);
			expect(session.state.items).toHaveLength(count);
			expect(session.running).toBe(false);
			await registry.switchBranch(id, revision.id, -1);
			expect(session.running).toBe(false);
			expect(session.state.items.at(-1)?.kind).toBe("notice");
		} finally {
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32")(
	"checks finishing during a tool join its next answer without waiting for a server or consuming a user follow-up",
	async () => {
		const { root, engine, registry, session, id } = await fixture();
		const policy = policyFor({ cwd: root, home: join(root, "home"), mode: "workspace-write" });
		const start = (command: string) => {
			const job = engine.jobs.start({ command, policy, sessionId: id, cwd: root, branch: session.conversation.id });
			engine.jobs.markBackground(job.id, "notify");
			return job.id;
		};
		try {
			await registry.prompt(id, "one", "!while [ ! -f finish ]; do sleep .05; done", false);
			await vi.waitFor(() => expect(Object.values(session.state.tools).at(-1)?.status).toBe("running"));
			await registry.prompt(id, "two", "next user request", false);
			const server = start("sleep 30");
			const checks = [start("echo first"), start("echo second; exit 3"), start("echo third")];
			const read = start("echo already-waited");
			await engine.jobs.wait(read, 2000, undefined, "output");
			await vi.waitFor(async () => {
				const inbox = (await engine.branchViews(id))[0]?.view.docs["pi.inbox"] as {
					items: { mode: string; content: unknown }[];
				};
				expect(inbox.items).toHaveLength(2);
				expect(inbox.items.find((item) => item.mode === "steer")?.content).toHaveLength(3);
			});
			writeFileSync(join(root, "finish"), "ok");
			await vi.waitFor(() => expect(session.running).toBe(false), { timeout: 5000 });
			const items = session.state.items;
			const notices = items.filter((item) => item.kind === "notice");
			expect(notices).toHaveLength(1);
			const batch = [notices[0]!, ...notices[0]!.shell!.additional];
			expect(batch).toHaveLength(3);
			for (const job of checks) expect(batch.some((item) => item.title.includes(job))).toBe(true);
			expect(batch.find((item) => item.title.includes("exit code: 3"))?.text).toContain("second");
			expect(items.slice(-4).map((item) => item.kind)).toEqual(["notice", "assistant", "user", "assistant"]);
			expect(engine.jobs.get(server)?.end).toBeUndefined();
		} finally {
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32")(
	"aborting queued shell writes and steers keeps UI receipts and returns unread output without breaking /goal",
	async () => {
		const { root, engine, registry, session, id } = await fixture();
		const policy = policyFor({ cwd: root, home: join(root, "home"), mode: "workspace-write" });
		try {
			await registry.prompt(id, "one", "!while [ ! -f finish ]; do sleep .05; done", false);
			await vi.waitFor(() => expect(Object.values(session.state.tools).at(-1)?.status).toBe("running"));
			const first = engine.jobs.start({
				command: "echo queued-before-abort",
				policy,
				sessionId: id,
				cwd: root,
				branch: session.conversation.id,
			});
			engine.jobs.markBackground(first.id, "notify");
			const live = (await engine.branchViews(id))[0]!.view.docs["pi.live"] as { run: { inputs: number[] } };
			const local = engine.jobs.start({
				command: "echo local-before-abort",
				policy,
				sessionId: id,
				cwd: root,
				branch: session.conversation.id,
				callId: "local-call",
			});
			engine.jobs.markBackground(local.id, "steer", false, live.run.inputs[0]);
			await vi.waitFor(async () => {
				const inbox = (await engine.branchViews(id))[0]?.view.docs["pi.inbox"] as { items: unknown[] };
				expect(inbox.items).toHaveLength(2);
			});

			await registry.abort(id);
			await vi.waitFor(() => expect(session.running).toBe(false));
			const inboxAfterAbort = (await engine.branchViews(id))[0]?.view.docs["pi.inbox"] as { items: unknown[] };
			expect(inboxAfterAbort.items).toHaveLength(0);
			const passive = session.state.items.find(
				(item): item is Extract<typeof item, { kind: "notice" }> =>
					item.kind === "notice" && item.title.includes(first.id),
			);
			expect(passive).toBeDefined();
			expect(passive?.shell).toBeUndefined();
			expect(session.state.items).toContainEqual(
				expect.objectContaining({ kind: "notice", shell: { passive: true, toolCallId: "local-call", additional: [] } }),
			);
			const entries = (await session.conversation.context(context)).entries.filter((e) => e.kind === JOB_ENTRY);
			expect(entries.flatMap((e) => e.model ?? [])).toEqual([]);
			for (const job of [first, local]) {
				expect(engine.jobs.get(job.id)?.uncollected).toBe(true);
				const collect = () => engine.jobs.collect(job.id, async () => false);
				expect((await collect())?.text).toBe(`${job.command.slice(5)}\n`);
				expect((await collect())?.text).toBe("");
			}

			const assistantsBefore = session.state.items.filter((item) => item.kind === "assistant").length;
			const second = engine.jobs.start({
				command: "echo after-abort",
				policy,
				sessionId: id,
				cwd: root,
				branch: session.conversation.id,
			});
			engine.jobs.markBackground(second.id, "notify");
			await engine.jobs.wait(second.id, 3000);
			await vi.waitFor(() =>
				expect(session.state.items.some((item) => item.kind === "notice" && item.title.includes(second.id))).toBe(true),
			);
			expect(session.running).toBe(false);
			expect(session.state.items.filter((item) => item.kind === "assistant")).toHaveLength(assistantsBefore);

			const goalOutcome = await registry.prompt(id, "goal-start", "/goal keep going", false);
			expect(goalOutcome).toBe("started");
			await registry.abort(id);
			await vi.waitFor(() => expect(session.running).toBe(false));
		} finally {
			writeFileSync(join(root, "finish"), "ok");
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(process.platform === "win32")(
	"jobBriefing skips already-notified large outputs and keeps running jobs ahead of newer uncollected exits",
	async () => {
		const { root, engine, session, id } = await fixture();
		const policy = policyFor({ cwd: root, home: join(root, "home"), mode: "workspace-write" });
		try {
			const server = engine.jobs.start({
				command: "sleep 30",
				policy,
				sessionId: id,
				cwd: root,
				branch: session.conversation.id,
			});
			engine.jobs.markBackground(server.id, "notify");

			const big = engine.jobs.start({
				command: "python3 -c 'print(\"x\" * 3000)' || printf '%03000d\\n' 0",
				policy,
				sessionId: id,
				cwd: root,
				branch: session.conversation.id,
			});
			engine.jobs.markBackground(big.id, "notify");
			await engine.jobs.wait(big.id, 5000);
			await vi.waitFor(() =>
				expect(session.state.items.some((item) => item.kind === "notice" && item.title.includes(big.id))).toBe(true),
			);

			const collectedIds: string[] = [];
			for (let i = 0; i < 18; i++) {
				const job = engine.jobs.start({
					command: `echo c${i}`,
					policy,
					sessionId: id,
					cwd: root,
					branch: session.conversation.id,
				});
				engine.jobs.markBackground(job.id, "collect");
				await engine.jobs.wait(job.id, 5000);
				collectedIds.push(job.id);
			}

			const briefing = session.jobBriefing();
			const text = JSON.stringify(briefing?.entry);
			expect(text).toContain(server.id);
			expect(text).not.toContain(big.id);
			expect(text).toContain(collectedIds.at(-1)!);
			expect(text).toContain("3 more; see job_list.");
		} finally {
			await session.close();
			await engine.close();
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000,
);
