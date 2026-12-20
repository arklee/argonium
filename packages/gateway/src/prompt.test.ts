import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizePrompt, promptSections } from "@argonium/shared";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { Conversation } from "@earendil-works/pi-durable";
import { createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { promptRenderer, promptSettings } from "./prompt.ts";
import { openSettings } from "./settings.ts";
import { scriptDeclaration, toolRules, withGuidelines } from "./tool-prompt.ts";
import { parseDisplayTarget } from "./workspace/path-target.ts";

it("shows a resolvable file link and an inline image in the default rules", () => {
	const { rules } = promptSections(promptSettings());
	const link = rules?.match(/\[app\.ts\]\(([^)]+)\)/);
	expect(parseDisplayTarget(link?.[1] ?? "")).toEqual({ target: "src/app.ts", line: 42 });
	expect(rules).toContain("![Preview](out/preview.png)");
});

it("keeps trusted tool rules in declaration order without duplicating or promoting tool descriptions", () => {
	const read = withGuidelines(createReadTool(), " first ", "", "shared");
	const write = withGuidelines(createWriteTool(), "shared", "last");
	expect(toolRules([read, write])).toBe("- first\n- shared\n- last");
	expect(toolRules([write])).toBe("- shared\n- last");
	expect(toolRules([JSON.parse(JSON.stringify(write))])).toBeUndefined();
	expect(scriptDeclaration(write).description).toBe(`${write.description}\n\n- shared\n- last`);
});

it("reads one revision per request and keeps an explicit empty rules list distinct from defaults", () => {
	const overrides = normalizePrompt({ preamble: " \n", rules: ["- first\r\n * second", " ", "• - third"] });
	expect(overrides).toEqual({ rules: ["first", "second", "third"] });
	expect(normalizePrompt(overrides)).toEqual(overrides);
	expect(promptSettings(promptSettings().defaults).overrides).toEqual({});
	let current = promptSettings(overrides);
	const render = promptRenderer(() => current);
	const request = {};
	const role = render(request).role;
	current = promptSettings({ preamble: "Updated", rules: [] });
	expect(render(request).rules).toBe("- first\n- second\n- third");
	expect(render({}).rules).toBeUndefined();
	expect(render({}).role).not.toBe(role);
	expect(render({}).role).toContain(current.fixed);
});

it("applies saved sections to the next actual model request, including on a fork, without changing tools", async () => {
	const root = mkdtempSync(join(tmpdir(), "argonium-prompt-"));
	const config = loadConfig({
		ARGONIUM_HOME: join(root, "gateway"),
		ARGONIUM_CWD: root,
		ARGONIUM_FAUX: "1",
		ARGONIUM_SANDBOX: "off",
		ARGONIUM_EXTERNAL_AGENTS: "off",
	});
	writeFileSync(join(root, "AGENTS.md"), "Project instructions stay.");
	const engine = await openEngine(config);
	try {
		engine.start();
		const { settings } = engine;
		const { id } = await engine.createSession(root);
		const model = { provider: "test-local", modelId: "gpt-5-test" };
		const fake = fauxProvider({ provider: model.provider, models: [{ id: model.modelId }], tokensPerSecond: 10000 });
		engine.models.models.setProvider(fake.provider);
		await engine.setModel(id, model, "off", "temporary");
		const chat = (await engine.conversation(id))!;
		const send = async (conversation: Conversation) => {
			let sent = "";
			let tools: string[] = [];
			fake.appendResponses([
				({ messages }) => {
					sent = getCurrentSystemPrompt(messages);
					tools = getCurrentTools(messages).map((tool) => tool.name);
					return fauxAssistantMessage("done");
				},
			]);
			const input = await conversation.submit({ type: "input", content: "test" }, context);
			expect((await input.wait(context)).status).toBe("done");
			await conversation.waitForIdle(context);
			expect(sent).toContain("Project instructions stay.");
			expect(sent).toContain("Use apply_patch");
			expect(sent).toContain(settings.prompt.fixed);
			return { sent, tools };
		};
		const initial = await send(chat);
		expect(initial.sent).toContain(settings.prompt.defaults.preamble);
		expect(initial.sent).toContain("<model>\nYou are powered by the model gpt-5-test.\n</model>");
		expect(initial.sent).not.toContain(model.provider);
		expect(initial.sent).not.toContain("<addendum>");
		const addendum = "Example:\n\n    - keep indentation";
		const custom = settings.savePrompt(0, { preamble: "Another role", rules: ["- Test rule"], addendum })!;
		expect(openSettings(config).prompt.overrides.addendum).toBe(addendum);
		const changed = await send(chat);
		expect(changed.tools).toEqual(initial.tools);
		expect(changed.sent).toContain(promptSections(custom).role);
		expect(changed.sent).toContain("<rules>\n- Test rule\n</rules>");
		expect(changed.sent).toContain(`<addendum>\n${addendum}\n</addendum>`);
		expect(changed.sent).not.toContain(settings.prompt.defaults.preamble);
		await engine.setPlanMode(id, true);
		const planning = await send(chat);
		expect(planning.sent.match(/Test rule/g)).toHaveLength(1);
		expect(planning.sent).toContain(engine.planMode(id).planPath);
		expect(planning.tools).toContain("exit_plan_mode");
		await engine.setPlanMode(id, false);
		// Re-enabled tools append to the transcript instead of moving earlier definitions.
		expect((await send(chat)).tools.toSorted()).toEqual(initial.tools.toSorted());
		const view = await chat.context(context);
		const fork = await chat.fork(view.entries.at(-1)!.id, { ownership: { kind: "ownerless" } }, context);
		settings.savePrompt(custom.revision, { rules: [], addendum: "  \n " });
		expect(openSettings(config).prompt.overrides).toEqual({ rules: [] });
		expect((await send(fork)).sent).not.toContain("<rules>");
		expect((await send(chat)).sent).not.toContain("Test rule");
		settings.savePrompt(settings.prompt.revision, settings.prompt.defaults);
		const restored = await send(chat);
		expect(restored.sent).toContain(settings.prompt.defaults.preamble);
		expect(restored.sent).not.toContain("<addendum>");
		expect(restored.sent).toContain(promptSections(settings.prompt).rules);
		expect(JSON.parse(readFileSync(join(config.home, "settings.json"), "utf8")).prompt).toEqual({ revision: 3 });
	} finally {
		await engine.close();
		rmSync(root, { recursive: true, force: true });
	}
});
