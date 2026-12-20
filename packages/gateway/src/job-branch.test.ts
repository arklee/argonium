import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

it.skipIf(process.platform === "win32").each([false, true])(
	"Code Mode reclaims a queued completion without replaying output (has another notice: %s)",
	async (batch) => {
		const { root, engine, registry, session, id } = await fixture();
		const policy = policyFor({ cwd: root, home: join(root, "home"), mode: "workspace-write" });
		try {
			engine.settings.update({ argon: { codemode: true } });
			const code = `
				const job = await tools.bash({ command: "while [ ! -f ready ]; do sleep .05; done; echo reclaimed; exit 6", run_in_background: true });
				await tools.bash({ command: "touch ready; while [ ! -f collect ]; do sleep .05; done" });
				const first = await tools.job_output({ job_id: job.jobId });
				const second = await tools.job_output({ job_id: job.jobId });
				return first + "|" + second;
			`;
			await registry.prompt(id, "start", `!!codemode ${JSON.stringify({ code })}`, false);
			const queued = async () => {
				const inbox = (await engine.branchViews(id))[0]?.view.docs["pi.inbox"] as {
					items: { mode: string; content: unknown }[];
				};
				return inbox.items.find((item) => item.mode === "steer")?.content;
			};
			await vi.waitFor(async () => expect(await queued()).toHaveLength(1), { timeout: 5000 });
			if (batch) {
				const other = engine.jobs.start({
					command: "echo separate",
					policy,
					sessionId: id,
					cwd: root,
					branch: session.conversation.id,
				});
				engine.jobs.markBackground(other.id, "notify");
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
