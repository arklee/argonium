import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertResponsesTools } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { expect, it, vi } from "vitest";
import { createPatchTool } from "./apply-patch.ts";
import { loadConfig } from "./config.ts";
import { EditUndo } from "./edit-undo.ts";
import { openEngine } from "./engine.ts";
import { resolveHarness } from "./model-harness.ts";
import { SessionRegistry } from "./sessions.ts";

it("selects GPT by model id, not by a compatible provider or an arbitrary model alias", () => {
	for (const modelId of ["gpt-5.6-luna", "openai/gpt-4o", "openai-codex/gpt-5.3-codex"])
		expect(resolveHarness({ modelId }).editing).toBe("patch");
	for (const modelId of ["deepseek-chat", "sonnet", "not-gpt-5", "custom"])
		expect(resolveHarness({ modelId }).editing).toBe("edit");
	expect(resolveHarness().editing).toBe("edit");
});

it("offers a grammar tool on Codex and the same patch input on function-only transports", () => {
	const tool = createPatchTool(() => "/workspace", new EditUndo());
	expect(convertResponsesTools([tool], { supportsOpenAIGrammarTools: true })).toMatchObject([
		{
			name: "apply_patch",
			type: "custom",
			format: { type: "grammar", syntax: "lark", definition: expect.stringContaining("*** Begin Patch") },
		},
	]);
	expect(convertResponsesTools([tool], { supportsOpenAIGrammarTools: false })).toMatchObject([
		{
			name: "apply_patch",
			type: "function",
			parameters: { required: ["input"], properties: { input: { type: "string" } } },
		},
	]);
});

it("uses the active model throughout a tool loop, gates every patch and switches back in the same chat", async () => {
	const root = mkdtempSync(join(tmpdir(), "argonium-harness-"));
	const cwd = join(root, "project"),
		home = join(root, "gateway");
	mkdirSync(cwd);
	const engine = await openEngine(
		loadConfig({
			ARGONIUM_HOME: home,
			ARGONIUM_CWD: cwd,
			ARGONIUM_FAUX: "1",
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_EXTERNAL_AGENTS: "off",
		}),
	);
	const registry = new SessionRegistry(
		engine,
		() => {},
		() => {},
	);
	const chat = await registry.create(cwd, "owner");
	try {
		const modelId = "gpt-5-test";
		const provider = "test-local";
		const fake = fauxProvider({ provider, models: [{ id: modelId }, { id: "other" }], tokensPerSecond: 10000 });
		engine.models.models.setProvider(fake.provider);
		// Reserve the scripted responses for the tool loop, not the parallel title request.
		await registry.update(chat.id, (record) => {
			record.name = "Tool loop";
		});
		await engine.setModel(chat.id, { modelId, provider }, "off", "temporary");
		const article = join(cwd, "file.txt");
		writeFileSync(article, "before\n");
		const request = (input: string) =>
			fauxAssistantMessage([fauxToolCall("apply_patch", { input: `*** Begin Patch\n${input}\n*** End Patch` })], {
				stopReason: "toolUse",
			});
		let counter = 0;
		const sent: { names: string[]; sections: string; system: string[]; prefix: string[] }[] = [];
		const send = async (reply: ReturnType<typeof fauxAssistantMessage>) => {
			fake.appendResponses([
				({ messages }) => {
					const system = messages.filter((message) => message.role === "system");
					sent.push({
						names: getCurrentTools(messages).map((t) => t.name),
						sections: getCurrentSystemPrompt(messages),
						system: system.map((message) => JSON.stringify(message)),
						prefix: messages.map((message) => JSON.stringify(message)),
					});
					return reply;
				},
				...(reply.stopReason === "toolUse" ? [fauxAssistantMessage("done")] : []),
			]);
			await registry.prompt(chat.id, `input-${++counter}`, `test${counter}`, false);
			await vi.waitFor(() => expect(sent).toHaveLength(counter), { timeout: 3000 });
		};
		const finish = async () => vi.waitFor(() => expect(chat.running).toBe(false), { timeout: 3000 });
		const checkPanel = async () => {
			const snapshot = await registry.contextBreakdown(chat.id);
			const tools = snapshot.categories.find((group) => group.key === "systemTools");
			expect(tools?.items?.map((item) => item.name).sort()).toEqual(sent.at(-1)!.names.toSorted());
		};
		const last = () => Object.values(chat.state.tools).at(-1);
		await send(request("*** Update File: file.txt\n@@\n-before\n+after\n*** Add File: second\n+hello"));
		await finish();
		expect(sent[0]?.names).toEqual(expect.arrayContaining(["read", "bash", "apply_patch"]));
		expect(sent[0]?.names).not.toContain("edit");
		expect(sent[0]?.names).not.toContain("write");
		await checkPanel();
		expect(sent[0]?.sections).toContain("Use apply_patch");
		const directRules = (sections: string) => sections.match(/<tool-rules>([\s\S]*?)<\/tool-rules>/)?.[1] ?? "";
		const directOnly = ["Use update_plan", "Use ask only", "Use Agent for"];
		for (const rule of [...directOnly, "Run bash commands"]) expect(directRules(sent[0]!.sections)).toContain(rule);
		expect(sent[0]?.sections).toContain("You are powered by the model gpt-5-test.");
		expect(last(), JSON.stringify(last())).toMatchObject({
			status: "done",
			diffs: [{ path: "file.txt" }, { path: "second" }],
		});
		expect(readFileSync(article, "utf8")).toBe("after\n");
		const applied = last()!;
		expect(applied.diffs?.[1]?.undoId).toBeUndefined();
		expect(chat.undoEdits([applied.diffs![0]!.undoId!]).restored).toHaveLength(1);
		expect(readFileSync(article, "utf8")).toBe("before\n");
		expect(last()?.diffs?.[0]?.undone).toBe(true);
		engine.settings.update({ argon: { codemode: true } });
		const script = (code: string) =>
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
		await send(script('await tools.write({path:"bypass",content:"bad"})'));
		await finish();
		expect(existsSync(join(cwd, "bypass"))).toBe(false);
		expect(sent.at(-1)?.sections).not.toContain("tools.write(");
		const hybrid = sent.at(-1)!;
		expect(hybrid.prefix.slice(0, sent[0]!.prefix.length)).toEqual(sent[0]!.prefix);
		expect(hybrid.names).toEqual(expect.arrayContaining(["codemode", "apply_patch", "bash"]));
		expect(hybrid.sections.match(/Use apply_patch/g)).toHaveLength(1);
		expect(hybrid.sections.match(/Run bash commands/g)).toHaveLength(1);
		expect(hybrid.sections.match(/appear in turn review/g)).toHaveLength(1);
		engine.settings.update({ argon: { codemode: "only" } });
		await send(
			script(
				"await tools.apply_patch({input:" +
					JSON.stringify("*** Begin Patch\n*** Add File: nested.txt\n+test\n*** End Patch") +
					"})",
			),
		);
		await finish();
		const only = sent.at(-1)!;
		await checkPanel();
		expect(only.names).toEqual(expect.arrayContaining(["codemode", "ask", "Agent"]));
		for (const name of ["read", "bash", "apply_patch", "edit", "write"]) expect(only.names).not.toContain(name);
		for (const rule of directOnly) expect(directRules(only.sections)).toContain(rule);
		expect(directRules(only.sections)).not.toContain("Run bash commands");
		expect(directRules(only.sections)).not.toContain("Use apply_patch");
		expect(only.sections.match(/Run bash commands/g)).toHaveLength(1);
		expect(only.sections.match(/appear in turn review/g)).toHaveLength(1);
		expect(only.sections).toContain("<codemode>");
		expect(only.sections).toContain("apply_patch(args:");
		expect(only.sections).not.toContain("write(args:");
		expect(only.sections.match(/Use apply_patch/g)).toHaveLength(1);
		expect(only.prefix.slice(0, hybrid.prefix.length)).toEqual(hybrid.prefix);
		expect(readFileSync(join(cwd, "nested.txt"), "utf8")).toBe("test\n");
		expect(
			Object.values(chat.state.tools).find((t) => t.name === "apply_patch" && t.parentToolCallId)?.diffs,
		).toMatchObject([{ path: "nested.txt" }]);
		await send(request("*** Add File: direct.txt\n+must not run"));
		await finish();
		expect(existsSync(join(cwd, "direct.txt"))).toBe(false);
		expect(last()?.status).toBe("error");
		expect(sent.at(-1)?.system).toEqual(only.system);
		engine.settings.update({ argon: { codemode: true } });
		const outside = join(root, "outside");
		await send(request("*** Delete File: file.txt\n*** Add File: ../outside\n+two"));
		expect(sent.at(-1)?.prefix.slice(0, only.prefix.length)).toEqual(only.prefix);
		expect(sent.at(-1)?.names).toContain("apply_patch");
		await vi.waitFor(() => expect(engine.approvals(chat.id)).toHaveLength(1));
		const approval = engine.approvals(chat.id)[0]!;
		expect(approval.diffs).toHaveLength(2);
		writeFileSync(outside, "changed");
		await expect(engine.answerApproval(approval.taskId, "allow")).rejects.toThrow(/changed/);
		await engine.answerApproval(approval.taskId, "deny");
		await finish();
		expect(existsSync(article)).toBe(true);
		await send(request("*** Update File: second\n*** Move to: ../moved\n@@\n-hello\n+world"));
		await vi.waitFor(() => expect(engine.approvals(chat.id)).toHaveLength(1));
		const move = engine.approvals(chat.id)[0]!;
		expect(move.files?.map((f) => f.path)).toEqual([join(cwd, "second"), join(root, "moved")]);
		await engine.setModel(chat.id, { provider, modelId: "other" }, "off", "temporary");
		await engine.answerApproval(move.taskId, "allow");
		await finish();
		expect(readFileSync(join(root, "moved"), "utf8")).toBe("world\n");
		await engine.setModel(chat.id, { provider, modelId }, "off", "temporary");
		await engine.setPermissionMode(chat.id, "read-only");
		await send(request("*** Delete File: file.txt"));
		await finish();
		expect(sent.at(-1)?.names).not.toContain("apply_patch");
		expect(sent.at(-1)?.names).toContain("read");
		expect(sent.at(-1)?.names).not.toContain("write");
		expect(sent.at(-1)?.names).not.toContain("edit");
		expect(sent.at(-1)?.sections).not.toContain("Use apply_patch");
		await checkPanel();
		expect(last()?.status).toBe("error");
		expect(existsSync(article)).toBe(true);
		engine.settings.update({ argon: { codemode: "only" } });
		await send(script('return ALL_TOOLS.map(t => t.name).join(",")'));
		await finish();
		expect(sent.at(-1)?.sections).not.toContain("apply_patch(args:");
		expect(sent.at(-1)?.sections).not.toContain("job_input(args:");
		expect(sent.at(-1)?.sections).not.toContain("Run bash commands");
		expect(last()?.output).toContain("read");
		expect(last()?.output).not.toMatch(/apply_patch|job_input|\bwrite\b/);
		engine.settings.update({ argon: { codemode: true } });
		await engine.setPlanMode(chat.id, true);
		const plan = engine.planMode(chat.id).planPath;
		await send(request(`*** Add File: ${plan}\n+plan`));
		await finish();
		expect(readFileSync(plan, "utf8")).toBe("plan\n");
		await checkPanel();
		await engine.setPlanMode(chat.id, false);
		await engine.setPermissionMode(chat.id, "workspace-write");
		await engine.setModel(chat.id, { provider, modelId: "other" }, "off", "temporary");
		await send(fauxAssistantMessage("ok"));
		await finish();
		expect(sent.at(-1)?.names).toEqual(expect.arrayContaining(["read", "bash", "edit", "write"]));
		expect(sent.at(-1)?.names).not.toContain("apply_patch");
		expect(sent.at(-1)?.sections).toContain("Prefer edit");
		await checkPanel();
		expect(sent.at(-1)?.sections).toContain("You are powered by the model other.");
		expect(sent.at(-1)?.sections).not.toContain("gpt-5-test");
		// An edit may find a differently spelled file. Approval, preview and execution must all use it.
		const actual = join(root, "meeting notes.txt");
		writeFileSync(actual, "original");
		const editArgs = { path: "../meeting　notes.txt", edits: [{ oldText: "original", newText: "updated" }] };
		await send(fauxAssistantMessage([fauxToolCall("edit", editArgs)], { stopReason: "toolUse" }));
		await vi.waitFor(() => expect(engine.approvals(chat.id)).toHaveLength(1));
		const edit = engine.approvals(chat.id)[0]!;
		expect(edit.files?.[0]?.path).toBe(actual);
		expect(edit.diffs).toEqual([{ path: "../meeting notes.txt", diff: "-1 original\n+1 updated" }]);
		await engine.answerApproval(edit.taskId, "allow");
		await finish();
		expect(readFileSync(actual, "utf8")).toBe("updated");
		expect(last()?.diffs?.[0]?.path).toBe("../meeting notes.txt");
		await send(
			script('await tools.apply_patch({input:"*** Begin Patch\\n*** Delete File: file.txt\\n*** End Patch"})'),
		);
		await finish();
		expect(existsSync(article)).toBe(true);
		// Unavailable editors are rejected by the script VM before a nested tool task can even start.
		expect(last()).toMatchObject({ name: "codemode", status: "error" });
		const patches = Object.values(chat.state.tools).filter((t) => t.name === "apply_patch" && t.parentToolCallId);
		expect(patches).toHaveLength(1);
		engine.settings.update({ argon: { codemode: false } });
		await send(fauxAssistantMessage("ok"));
		await finish();
		expect(sent.at(-1)?.names).not.toContain("codemode");
		expect(sent.at(-1)?.sections).not.toContain("<codemode>");
		expect(sent.at(-1)?.sections).toContain("Prefer edit");
	} finally {
		await chat.close();
		await engine.close();
		rmSync(root, { recursive: true, force: true });
	}
}, 15000);
