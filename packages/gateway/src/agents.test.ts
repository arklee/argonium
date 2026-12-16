import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentInfo, deleteAgent, discoverAgents, findAgent, parseAgentFile, saveAgent } from "./agents.ts";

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
		const agents = discoverAgents(scratch());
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
		const agents = discoverAgents(home, cwd);
		expect(findAgent(agents, "explore")).toMatchObject({ source: "user", description: "mine", readOnly: false });
		expect(findAgent(agents, "reviewer")).toMatchObject({
			source: "project",
			readOnly: true,
			model: "faux/faux-1",
			systemPrompt: "Project.",
		});
		expect(findAgent(discoverAgents(home), "reviewer")).toMatchObject({ source: "user", tools: ["read", "bash"] });
		expect(agentInfo(findAgent(agents, "explore")!)).toMatchObject({ builtin: true, modified: true });
	});

	it("skips files whose name cannot be a type, and warns about what it does not apply", () => {
		const home = scratch();
		mkdirSync(join(home, "agents"));
		writeFileSync(join(home, "agents", "Bad Name.md"), "---\ndescription: x\n---\n");
		writeFileSync(join(home, "agents", "wide.md"), "---\npermissionMode: full-access\n---\n");
		const agents = discoverAgents(home);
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
		expect(discoverAgents(home).map((agent) => agent.name)).toEqual(["general-purpose", "explore", "checker"]);
		expect(() => saveAgent(home, { name: "../x", description: "d", systemPrompt: "" })).toThrow();
		expect(() => deleteAgent(home, "../checker")).toThrow();
		deleteAgent(home, "checker");
		expect(() => deleteAgent(home, "checker")).toThrow();
		expect(discoverAgents(home)).toHaveLength(2);
	});
});
