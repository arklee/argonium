import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { openEngine } from "./engine.ts";
import { JOB_ENTRY } from "./project.ts";
import { SessionRegistry } from "./sessions.ts";

it.skipIf(process.platform === "win32")(
	"an inactive branch receives a job notice without waking either branch",
	async () => {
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
		const id = session.id;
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
