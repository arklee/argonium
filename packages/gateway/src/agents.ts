/**
 * Agent types: what a subagent can be started as.
 *
 * Two are built in. More are Markdown files, the front matter saying what the type is and the body what it is told:
 *
 *     ---
 *     name: reviewer
 *     description: Reviews a change for bugs. Reads only.
 *     tools: read, bash
 *     permissionMode: read-only
 *     model: anthropic/claude-sonnet-5-5
 *     ---
 *     You review code changes. ...
 *
 * A person's own are in `<gateway home>/agents/`, a project's in `<project>/.argonium/agents/`. A project's file
 * replaces a person's of the same name, and either replaces a built-in one. A type can narrow what its subagent may do
 * (fewer tools, reading only); it can never widen it: a subagent works under its session's permissions.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SubagentInfo, SubagentPresetInput } from "@argonium/shared";

export interface AgentDefinition {
	/** Set only by gateway discovery, never by Markdown. */
	transport?: "cli" | "acp";
	inheritContext?: boolean;
	name: string;
	description: string;
	source: "builtin" | "user" | "project";
	path?: string;
	displayName?: string;
	color?: string;
	/** The only tools it is offered; absent: all of them. */
	tools?: string[];
	/** "provider/id"; absent: the model of the session that starts it. */
	model?: string;
	thinking?: string;
	/** It reads and reports, and changes nothing. */
	readOnly: boolean;
	/** `worktree`: each one of this type works in a git worktree of its own. */
	isolation?: "worktree";
	/** Model turns it gets for one round before it is told to wrap up; absent: the default. */
	maxTurns?: number;
	/** What it is told besides the rules every subagent gets. */
	systemPrompt: string;
	warnings?: string[];
}

export const DEFAULT_AGENT = "general-purpose";
export const DEFAULT_MAX_TURNS = 60;

export const BUILTIN_AGENTS: readonly AgentDefinition[] = [
	{
		name: "general-purpose",
		description:
			"Researches and makes changes: reads, edits files and runs commands, under your permissions. For tasks of several steps and for searches you are not sure to get right in a few tries.",
		source: "builtin",
		readOnly: false,
		systemPrompt: "",
	},
	{
		name: "explore",
		description:
			"Only reads: searches the code, reads files, answers questions about them. Fast and changes nothing. For finding where something is and how it works; say how thorough to be.",
		source: "builtin",
		readOnly: true,
		systemPrompt:
			"You search and read code to answer a question. Look in several places and under several names before concluding something is absent. Report what you found with paths and line numbers; quote only the lines that matter.",
	},
];

const NAME = /^[a-z][a-z0-9-]{0,39}$/;
export const agentsDirOf = (home: string) => join(home, "agents");

/** Front matter as plain `key: value` lines; a value is text, or a list written `a, b`, `[a, b]` or as `- a` lines. */
export function parseAgentFile(text: string): { fields: Record<string, string | string[]>; body: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
	if (!match) return { fields: {}, body: text.trim() };
	const fields: Record<string, string | string[]> = {};
	let list: string[] | undefined;
	for (const line of match[1]!.split(/\r?\n/)) {
		const item = /^\s+-\s+(.*)$/.exec(line);
		if (item && list) {
			list.push(unquote(item[1]!));
			continue;
		}
		const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
		if (!pair) continue;
		const key = pair[1]!.replace(/[-_](\w)/g, (_, letter: string) => letter.toUpperCase());
		const value = pair[2]!.trim();
		if (value === "") {
			list = [];
			fields[key] = list;
		} else {
			list = undefined;
			fields[key] = unquote(value);
		}
	}
	return { fields, body: match[2]!.trim() };
}

const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2");
const listOf = (value: string | string[] | undefined): string[] | undefined => {
	if (value === undefined) return undefined;
	const items = Array.isArray(value) ? value : value.replace(/^\[|\]$/g, "").split(",");
	const cleaned = items.map(unquote).filter(Boolean);
	return cleaned.length ? cleaned : undefined;
};
const textOf = (value: string | string[] | undefined) => (typeof value === "string" && value ? value : undefined);

function readDefinition(path: string, source: "user" | "project"): AgentDefinition | undefined {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
	const { fields, body } = parseAgentFile(text);
	const name = (textOf(fields.name) ?? path.split(/[\\/]/).at(-1)!.replace(/\.md$/, "")).toLowerCase();
	if (!NAME.test(name)) return undefined;
	const warnings: string[] = [];
	const description = textOf(fields.description);
	if (!description) warnings.push("No description: the model cannot tell when to use this type.");
	const mode = textOf(fields.permissionMode);
	if (mode && mode !== "read-only" && mode !== "default")
		warnings.push(`permissionMode "${mode}" is not applied: a subagent works under its session's permissions.`);
	const inherit = textOf(fields.inheritContext);
	const displayName = textOf(fields.displayName);
	const color = textOf(fields.color);
	const tools = listOf(fields.tools);
	const model = textOf(fields.model);
	const thinking = textOf(fields.thinking);
	const turns = Number(textOf(fields.maxTurns));
	const maxTurns = Number.isInteger(turns) && turns > 0 ? turns : undefined;
	return {
		name,
		description: description ?? name,
		...(inherit === "true" || inherit === "false" ? { inheritContext: inherit === "true" } : {}),
		source,
		path,
		...(displayName ? { displayName } : {}),
		...(color ? { color } : {}),
		...(tools ? { tools } : {}),
		...(model ? { model } : {}),
		...(thinking ? { thinking } : {}),
		...(maxTurns ? { maxTurns } : {}),
		...(textOf(fields.isolation) === "worktree" ? { isolation: "worktree" as const } : {}),
		readOnly: mode === "read-only",
		systemPrompt: body,
		...(warnings.length ? { warnings } : {}),
	};
}

function readDir(dir: string, source: "user" | "project"): AgentDefinition[] {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	return names
		.filter((name) => name.endsWith(".md"))
		.sort()
		.flatMap((name) => readDefinition(join(dir, name), source) ?? []);
}

/**
 * Every type a session in `cwd` can start, built-in ones first. Read from disk each time: an edit applies at once.
 * Without `customize` (the switch in Settings, off at first) there are only the built-in ones, and no file is read.
 */
export function discoverAgents(home: string, cwd: string | undefined, customize: boolean): AgentDefinition[] {
	const byName = new Map<string, AgentDefinition>(BUILTIN_AGENTS.map((agent) => [agent.name, agent]));
	if (!customize) return [...byName.values()];
	for (const agent of readDir(agentsDirOf(home), "user")) byName.set(agent.name, agent);
	if (cwd) for (const agent of readDir(join(cwd, ".argonium", "agents"), "project")) byName.set(agent.name, agent);
	return [...byName.values()];
}

const oneLine = (value: string) => value.replace(/\s*\r?\n\s*/g, " ").trim();
const fileOf = (agent: {
	name: string;
	inheritContext?: boolean;
	description: string;
	displayName?: string;
	color?: string;
	tools?: string[];
	model?: string;
	thinking?: string;
	maxTurns?: number;
	isolation?: "worktree";
	readOnly: boolean;
	systemPrompt: string;
}) => {
	const front = [
		`name: ${agent.name}`,
		`description: ${oneLine(agent.description)}`,
		...(agent.displayName?.trim() ? [`display_name: ${oneLine(agent.displayName)}`] : []),
		...(agent.color?.trim() ? [`color: "${agent.color.trim()}"`] : []),
		...(agent.tools?.length ? [`tools: ${agent.tools.join(", ")}`] : []),
		...(agent.model?.trim() ? [`model: ${agent.model.trim()}`] : []),
		...(agent.thinking ? [`thinking: ${agent.thinking}`] : []),
		...(agent.inheritContext !== undefined ? [`inheritContext: ${agent.inheritContext}`] : []),
		...(agent.maxTurns ? [`maxTurns: ${agent.maxTurns}`] : []),
		...(agent.readOnly ? ["permissionMode: read-only"] : []),
		...(agent.isolation ? [`isolation: ${agent.isolation}`] : []),
	];
	return `---\n${front.join("\n")}\n---\n\n${agent.systemPrompt.trim()}\n`;
};

/** Write each built-in type to the person's folder as a file to edit, where there is none of that name yet. */
export function exportBuiltins(home: string): void {
	const dir = agentsDirOf(home);
	mkdirSync(dir, { recursive: true });
	for (const agent of BUILTIN_AGENTS) {
		const path = join(dir, `${agent.name}.md`);
		if (!existsSync(path)) writeFileSync(path, fileOf(agent));
	}
}

export const findAgent = (agents: readonly AgentDefinition[], name: string | undefined) =>
	agents.find((agent) => agent.name === (name ?? DEFAULT_AGENT).trim().toLowerCase());

export function agentInfo(agent: AgentDefinition): SubagentInfo {
	const shipped = BUILTIN_AGENTS.find((other) => other.name === agent.name);
	const builtin = shipped !== undefined;
	return {
		name: agent.name,
		description: agent.description,
		source: agent.source,
		...(agent.transport ? { transport: agent.transport } : {}),
		...(agent.inheritContext !== undefined ? { inheritContext: agent.inheritContext } : {}),
		...(builtin ? { builtin: true } : {}),
		...(shipped && agent.source !== "builtin" && fileOf(agent) !== fileOf(shipped) ? { modified: true } : {}),
		...(agent.path ? { path: agent.path } : {}),
		...(agent.displayName ? { displayName: agent.displayName } : {}),
		...(agent.color ? { color: agent.color } : {}),
		systemPrompt: agent.systemPrompt,
		...(agent.tools ? { tools: agent.tools } : {}),
		...(agent.model ? { model: agent.model } : {}),
		...(agent.thinking ? { thinking: agent.thinking as never } : {}),
		...(agent.readOnly ? { permissionMode: "read-only" as const } : {}),
		...(agent.maxTurns ? { maxTurns: agent.maxTurns } : {}),
		...(agent.warnings ? { warnings: agent.warnings } : {}),
	};
}

const presetFields = new Set<string>([
	"originalName",
	"name",
	"description",
	"displayName",
	"color",
	"systemPrompt",
	"tools",
	"model",
	"thinking",
	"permissionMode",
	"inheritContext",
	"maxTurns",
] satisfies (keyof SubagentPresetInput)[]);

/** Write one of a person's own types. Renaming removes the file of the old name. */
export function saveAgent(home: string, preset: SubagentPresetInput): AgentDefinition {
	for (const field of Object.keys(preset)) {
		if (!presetFields.has(field)) throw new Error(`Unsupported subagent preset field: ${field}`);
	}
	if (preset.permissionMode !== undefined && preset.permissionMode !== "read-only")
		throw new Error("Unsupported permissionMode: omit it to inherit or use read-only.");
	if (preset.maxTurns !== undefined && (!Number.isSafeInteger(preset.maxTurns) || preset.maxTurns < 1))
		throw new Error("maxTurns must be a positive integer.");
	const name = preset.name.trim().toLowerCase();
	if (!NAME.test(name))
		throw new Error("A type's name is lowercase letters, digits and dashes, starting with a letter, at most 40 long.");
	if (!preset.description.trim()) throw new Error("A type needs a description: it tells the model when to use it.");
	const dir = agentsDirOf(home);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `${name}.md`);
	// Isolation is file-only; editing (including renaming) must not move work back into the main checkout.
	const before = preset.originalName?.trim().toLowerCase() || name;
	if (!NAME.test(before)) throw new Error("Invalid originalName.");
	const originalPath = join(dir, `${before}.md`);
	const isolation = readDefinition(originalPath, "user")?.isolation;
	writeFileSync(
		path,
		fileOf({
			name,
			description: preset.description,
			isolation,
			inheritContext: preset.inheritContext,
			...(preset.displayName ? { displayName: preset.displayName } : {}),
			...(preset.color ? { color: preset.color } : {}),
			...(preset.tools ? { tools: preset.tools } : {}),
			...(preset.model ? { model: preset.model } : {}),
			...(preset.thinking ? { thinking: preset.thinking } : {}),
			...(preset.maxTurns ? { maxTurns: preset.maxTurns } : {}),
			readOnly: preset.permissionMode === "read-only",
			systemPrompt: preset.systemPrompt,
		}),
	);
	if (before !== name) rmSync(originalPath, { force: true });
	return readDefinition(path, "user")!;
}

/** Remove one of a person's own types; a built-in one it replaced is back as it was. */
export function deleteAgent(home: string, name: string): void {
	const wanted = name.trim().toLowerCase();
	if (!NAME.test(wanted)) throw new Error(`No such type: ${name}`);
	const path = join(agentsDirOf(home), `${wanted}.md`);
	if (!existsSync(path)) throw new Error(`No such type of your own: ${name}`);
	rmSync(path);
}
