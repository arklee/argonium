import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SubagentPresetInput } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import {
	agentInfo,
	deleteAgent,
	discoverAgents,
	exportBuiltins,
	findAgent,
	parseAgentFile,
	saveAgent,
} from "./agents.ts";

const scratch = () => mkdtempSync(join(tmpdir(), "argonium-agents-"));

describe("agent types", () => {
	it("reads front matter with text, inline lists and dash lists", () => {
		const { fields, body } = parseAgentFile(
			'---\nname: reviewer\ndescription: "Reviews a change"\ntools: [read, bash]\npermission-mode: read-only\nskills:\n  - a\n  - b\n---\n\nYou review.\n',
		);
		expect(fields).toEqual({
			name: "reviewer",
			description: "Reviews a change",
			tools: "[read, bash]",
			permissionMode: "read-only",
			skills: ["a", "b"],
		});
		expect(body).toBe("You review.");
	});

	it("has the built-in types when nothing is on disk", () => {
		const agents = discoverAgents(scratch(), undefined, true);
		expect(agents.map((agent) => agent.name)).toEqual(["general-purpose", "explore"]);
		expect(findAgent(agents, undefined)?.name).toBe("general-purpose");
		expect(findAgent(agents, "Explore")?.readOnly).toBe(true);
	});

	it("a project's type replaces a person's, which replaces a built-in one", () => {
		const home = scratch();
		const cwd = scratch();
		mkdirSync(join(home, "agents"));
		mkdirSync(join(cwd, ".argonium", "agents"), { recursive: true });
		writeFileSync(join(home, "agents", "explore.md"), "---\ndescription: mine\n---\nMine.");
		writeFileSync(join(home, "agents", "reviewer.md"), "---\ndescription: user's\ntools: read, bash\n---\nUser.");
		writeFileSync(
			join(cwd, ".argonium", "agents", "reviewer.md"),
			"---\ndescription: project's\npermissionMode: read-only\nmodel: faux/faux-1\n---\nProject.",
		);
		const agents = discoverAgents(home, cwd, true);
		expect(findAgent(agents, "explore")).toMatchObject({ source: "user", description: "mine", readOnly: false });
		expect(findAgent(agents, "reviewer")).toMatchObject({
			source: "project",
			readOnly: true,
			model: "faux/faux-1",
			systemPrompt: "Project.",
		});
		expect(findAgent(discoverAgents(home, undefined, true), "reviewer")).toMatchObject({
			source: "user",
			tools: ["read", "bash"],
		});
		expect(agentInfo(findAgent(agents, "explore")!)).toMatchObject({ builtin: true, modified: true });
	});

	it("skips files whose name cannot be a type, and warns about what it does not apply", () => {
		const home = scratch();
		mkdirSync(join(home, "agents"));
		writeFileSync(join(home, "agents", "Bad Name.md"), "---\ndescription: x\n---\n");
		writeFileSync(join(home, "agents", "wide.md"), "---\npermissionMode: full-access\n---\n");
		const agents = discoverAgents(home, undefined, true);
		expect(agents.map((agent) => agent.name)).toEqual(["general-purpose", "explore", "wide"]);
		expect(findAgent(agents, "wide")).toMatchObject({ readOnly: false });
		expect(findAgent(agents, "wide")?.warnings).toHaveLength(2);
	});

	it("saves, renames and deletes a person's own type", () => {
		const home = scratch();
		const saved = saveAgent(home, {
			name: "Tester",
			description: "Runs the tests\nand reports",
			systemPrompt: "Run them.",
			tools: ["bash"],
			permissionMode: "read-only",
		});
		expect(saved).toMatchObject({
			name: "tester",
			description: "Runs the tests and reports",
			tools: ["bash"],
			readOnly: true,
			systemPrompt: "Run them.",
		});
		saveAgent(home, { originalName: "tester", name: "checker", description: "Checks", systemPrompt: "" });
		expect(discoverAgents(home, undefined, true).map((agent) => agent.name)).toEqual([
			"general-purpose",
			"explore",
			"checker",
		]);
		expect(() => saveAgent(home, { name: "../x", description: "d", systemPrompt: "" })).toThrow();
		expect(() => deleteAgent(home, "../checker")).toThrow();
		deleteAgent(home, "checker");
		expect(() => deleteAgent(home, "checker")).toThrow();
		expect(discoverAgents(home, undefined, true)).toHaveLength(2);
	});

	it("round trips the native fork preference without accepting launch commands from a preset", () => {
		const home = scratch();
		saveAgent(home, { name: "review", description: "Review", systemPrompt: "Review", inheritContext: true });
		const type = findAgent(discoverAgents(home, undefined, true), "review")!;
		expect(agentInfo(type).inheritContext).toBe(true);
		writeFileSync(join(home, "agents", "codex.md"), "---\ntransport: acp\nprogram: test\n---\n");
		expect(findAgent(discoverAgents(home, undefined, true), "codex")?.transport).toBeUndefined();
	});

	it.each([
		["memory", "user"],
		["deny", ["write"]],
		["extensions", false],
		["skills", ["a"]],
		["mcp", false],
		["permissionMode", "workspace-write"],
		["permissionMode", "full-access"],
		["maxTurns", 0],
	])("rejects unsupported or invalid %s before overwriting a preset", (key, value) => {
		const home = scratch();
		const preset = { name: "review", description: "Review", systemPrompt: "Check." };
		saveAgent(home, { ...preset, permissionMode: "read-only" });
		expect(() => saveAgent(home, { ...preset, [key]: value } as SubagentPresetInput)).toThrow(key);
		expect(findAgent(discoverAgents(home, undefined, true), "review")?.readOnly).toBe(true);
	});

	it("keeps worktree isolation through edits and renames, independent of the allowlist", () => {
		const home = scratch();
		mkdirSync(join(home, "agents"));
		writeFileSync(join(home, "agents", "review.md"), "---\nisolation: worktree\ndescription: Review\n---\n");
		const preset = {
			name: "review",
			description: "Review",
			systemPrompt: "Check.",
			tools: ["read", "bash", "grep", "find", "ls"],
			maxTurns: 12,
			inheritContext: false,
		};
		expect(saveAgent(home, preset)).toMatchObject({ ...preset, isolation: "worktree", readOnly: false });
		const renamed = saveAgent(home, {
			...preset,
			originalName: "review",
			name: "reviewer",
			permissionMode: "read-only",
		});
		expect(renamed.isolation).toBe("worktree");
		expect(agentInfo(renamed)).toMatchObject({ ...preset, name: "reviewer", permissionMode: "read-only" });
	});

	it("reads no files while custom types are off, and exports the built-in ones unchanged", () => {
		const home = scratch();
		saveAgent(home, { name: "tester", description: "Runs tests", systemPrompt: "", maxTurns: 5 });
		expect(discoverAgents(home, undefined, false).map((agent) => agent.name)).toEqual(["general-purpose", "explore"]);
		expect(findAgent(discoverAgents(home, undefined, true), "tester")?.maxTurns).toBe(5);
		exportBuiltins(home);
		const agents = discoverAgents(home, undefined, true);
		expect(findAgent(agents, "explore")).toMatchObject({ source: "user", readOnly: true });
		expect(agentInfo(findAgent(agents, "explore")!).modified).toBeUndefined();
		saveAgent(home, { name: "explore", description: "Changed", systemPrompt: "" });
		exportBuiltins(home);
		expect(agentInfo(findAgent(discoverAgents(home, undefined, true), "explore")!)).toMatchObject({
			description: "Changed",
			modified: true,
		});
	});
});
