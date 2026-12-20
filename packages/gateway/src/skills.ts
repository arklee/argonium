import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SessionSkill, SlashCommand } from "@argonium/shared";
import { parseAgentFile } from "./agents.ts";
import { hatchPet } from "./hatch-pet.ts";

const MAX_HEADER = 8 * 1024;
const MAX_FILE = 64 * 1024;
const MAX_PROMPT = 24 * 1024;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
type Runtime = { YAML?: { parse(text: string): unknown } };
const yaml = (globalThis as typeof globalThis & { Bun?: Runtime }).Bun?.YAML;

/** Discovery reads only a prefix. Recheck the canonical path on invocation in case a directory was replaced. */
function readSkill(path: string, limit: number) {
	try {
		if (!lstatSync(path).isFile() || realpathSync.native(path) !== path) return;
		const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE) return;
			const buffer = Buffer.alloc(Math.min(stat.size, limit));
			const bytes = readSync(fd, buffer);
			const text = buffer.toString("utf8", 0, bytes);
			const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
			if (!header) return;
			const fields = yaml ? yaml.parse(header[1]!) : parseAgentFile(text).fields;
			if (!fields || typeof fields !== "object") return;
			const data = fields as Record<string, unknown>;
			const name = data.name ?? basename(dirname(path));
			if (typeof name !== "string" || name.length > 64 || !NAME.test(name)) return;
			if (typeof data.description !== "string") return;
			const description = data.description.trim().replace(/\s+/g, " ");
			if (!description || description.length > 1024) return;
			const manual = data["disable-model-invocation"] ?? data.disableModelInvocation;
			const disableModelInvocation = manual === true || manual === "true";
			return {
				skill: { path, name, description, disableModelInvocation, enabled: true },
				body: text.slice(header[0].length).trim(),
			};
		} finally {
			closeSync(fd);
		}
	} catch {
		// Missing, unreadable or malformed skills don't break the rest of the catalog.
		return;
	}
}

function discover(base: string, scope: string): SessionSkill[] {
	const skills: SessionSkill[] = [];
	try {
		// The configured home/cwd may itself be an alias. Never follow links below it.
		const parent = join(realpathSync.native(base), scope);
		const root = join(parent, "skills");
		if (!lstatSync(parent).isDirectory() || !lstatSync(root).isDirectory()) return skills;
		const dir = opendirSync(root);
		const names: string[] = [];
		try {
			for (let i = 0; i < 512; i++) {
				const entry = dir.readSync();
				if (!entry) break;
				if (entry.isDirectory() && !entry.name.startsWith(".")) names.push(entry.name);
			}
		} finally {
			dir.closeSync();
		}
		for (const name of names.sort()) {
			const file = readSkill(join(root, name, "SKILL.md"), MAX_HEADER);
			if (file) skills.push(file.skill);
		}
	} catch {
		// Most sessions have only a subset of the supported roots.
	}
	return skills;
}

function escapeXml(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export class SkillCatalog {
	private readonly roots = new Map<string, SessionSkill[]>();

	constructor(
		private readonly home: string,
		private readonly userHome = homedir(),
	) {}

	invalidate(): void {
		this.roots.clear();
	}

	list(cwd: string, trusted: boolean, overrides: Record<string, boolean> = {}): SessionSkill[] {
		const skills = new Map<string, SessionSkill>();
		const paths = new Set<string>();
		const add = (base: string, scope: string) => {
			const key = `${scope}:${base}`;
			let entries = this.roots.get(key);
			if (!entries) {
				entries = discover(base, scope);
				if (this.roots.size >= 64) this.roots.delete(this.roots.keys().next().value!);
				this.roots.set(key, entries);
			}
			for (const skill of entries) {
				if (skills.has(skill.name) || paths.has(skill.path)) continue;
				paths.add(skill.path);
				skills.set(skill.name, { ...skill, enabled: overrides[skill.path] ?? true });
			}
		};
		if (trusted && cwd) {
			add(cwd, ".argonium");
			add(cwd, ".agents");
			add(cwd, ".claude");
		}
		add(this.home, "");
		add(this.userHome, ".agents");
		add(this.userHome, ".claude");
		const builtin = hatchPet.skill;
		if (!skills.has(builtin.name)) skills.set(builtin.name, { ...builtin, enabled: overrides[builtin.path] ?? true });
		return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	prompt(skills: SessionSkill[]): string | undefined {
		let entries = "";
		for (const skill of skills) {
			if (!skill.enabled || skill.disableModelInvocation) continue;
			const entry = `<skill name="${escapeXml(skill.name)}" path="${escapeXml(skill.path)}">${escapeXml(skill.description)}</skill>\n`;
			if (entries.length + entry.length <= MAX_PROMPT) entries += entry;
		}
		if (!entries) return;
		return [
			"When a task matches a skill description, read its SKILL.md at the listed path before using it.",
			"Resolve relative paths from the skill's directory. Read supporting files only as needed.",
			`<available_skills>\n${entries}</available_skills>`,
		].join("\n");
	}

	commands(skills: SessionSkill[]): SlashCommand[] {
		return skills
			.filter((skill) => skill.enabled)
			.map(({ name, description, path }) => ({
				name: `skill:${name}`,
				description,
				source: "skill",
				origin: path === hatchPet.skill.path ? "builtin" : "local",
				completesArguments: false,
			}));
	}

	expand(text: string, skills: SessionSkill[]): string {
		const match = /^\/skill:(\S*)/.exec(text);
		if (!match) return text;
		const name = match[1]!;
		const skill = skills.find((entry) => entry.name === name);
		if (!skill) throw new Error(`Unknown skill: ${name.slice(0, 64)}`);
		if (!skill.enabled) throw new Error(`Skill is disabled: ${name}`);
		const builtin = skill.path === hatchPet.skill.path;
		const file = builtin ? hatchPet : readSkill(skill.path, MAX_FILE);
		if (!file?.body || file.skill.name !== name) throw new Error(`Skill unavailable: ${name}. Reload skills.`);
		const args = text.slice(match[0].length).trimStart();
		if (args.length > MAX_FILE) throw new Error("Skill arguments are too long.");
		return [
			builtin
				? "Use this built-in skill."
				: "Use this skill. Resolve relative paths from the directory containing its SKILL.md.",
			`<skill name="${escapeXml(name)}" path="${escapeXml(skill.path)}">`,
			escapeXml(file.body),
			"</skill>",
			`<user_arguments>${escapeXml(args)}</user_arguments>`,
		].join("\n");
	}
}
