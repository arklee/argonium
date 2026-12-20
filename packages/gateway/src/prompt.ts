/**
 * The system prompt: what the agent is, where it runs, and the instruction files of the project it works in.
 * Sections render before each request; Durable sends one again only when its text changed.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
	normalizePrompt,
	PROMPT_LIMITS,
	type PromptOverrides,
	type PromptSettings,
	promptSections,
} from "@argonium/shared";
import { defineExtension, section } from "@earendil-works/pi-durable";
import * as z from "zod";

const revision = z.int().nonnegative();
const overrides = z.strictObject({
	preamble: z.string().max(PROMPT_LIMITS.preamble).optional(),
	addendum: z.string().max(PROMPT_LIMITS.addendum).optional(),
	rules: z
		.array(z.string().max(PROMPT_LIMITS.rules))
		.max(PROMPT_LIMITS.rules)
		.refine((lines) => lines.join("\n").length <= PROMPT_LIMITS.rules)
		.optional(),
});
export const promptChange = z.strictObject({ revision, overrides });
const storedPrompt = overrides.extend({ revision: revision.default(0) });

const defaults = {
	addendum: "",
	preamble: `You are Argonium, a coding agent working in a directory on the user's machine through tools.
The user reads your answers in a chat client, often on another device, and may be away while you work.`,
	rules: [
		"Read before you change: look at the files and their surroundings, then make the smallest change that does the job.",
		"Follow existing project conventions. Preserve changes you did not make unless the user asks you to undo them.",
		"Use the tools to find out instead of guessing; run the project's own checks (tests, type checks, linters) after a change when they exist.",
		"Answer briefly in the user's language, in GitHub-flavored Markdown. Say what changed, what you verified and what remains unverified.",
		"Link files with relative Markdown paths, e.g. [app.ts](src/app.ts#L42), and embed images as ![Preview](out/preview.png).",
	],
};

const fixed = `- Paths in tool calls are relative to the working directory unless absolute.
- A tool call may wait for the user's approval. A declined call is an answer: do not retry it in another form; say what you would need and carry on with what you can do.
- Do not run commands that are destructive or reach outside the project (deleting data, force-pushing, changing system settings) unless the user asked for exactly that.`;

export function promptSettings({
	revision = 0,
	...overrides
}: PromptOverrides & { revision?: number } = {}): PromptSettings {
	return { defaults, fixed, revision, overrides: normalizePrompt(overrides, defaults) };
}

export function readPrompt(value: unknown) {
	if (value === undefined) return promptSettings();
	const parsed = storedPrompt.safeParse(value);
	if (parsed.success) return promptSettings(parsed.data);
	console.warn("Invalid prompt in settings.json; using the gateway defaults.");
	return promptSettings();
}

/** Durable passes the same input to each section, but may await other sections between them. */
export function promptRenderer(read: () => PromptSettings) {
	const requests = new WeakMap<object, ReturnType<typeof promptSections>>();
	return (input: object) => {
		let rendered = requests.get(input);
		if (!rendered) {
			rendered = promptSections(read());
			requests.set(input, rendered);
		}
		return rendered;
	};
}

const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
const MAX_FILE_CHARS = 40_000;

/** Instruction files that apply in `cwd`: the gateway-wide one, then every one from the outermost directory inwards. */
export function instructionFiles(cwd: string, home: string, folderless = false): { path: string; text: string }[] {
	const candidates = [join(home, "AGENTS.md")];
	const chain: string[] = [];
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		chain.unshift(dir);
		// Stop at the user's home directory and at the root: what lies above is not the project's.
		if (folderless || dir === homedir() || dirname(dir) === dir) break;
	}
	for (const dir of chain) {
		// The first file a directory has wins, so a repository keeping both names is not read twice.
		const found = INSTRUCTION_FILES.map((name) => join(dir, name)).find(
			(path) => existsSync(path) && statSync(path).isFile(),
		);
		if (found) candidates.push(found);
	}
	const files: { path: string; text: string }[] = [];
	for (const path of candidates) {
		try {
			const text = readFileSync(path, "utf8").trim();
			if (text)
				files.push({
					path,
					text: text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n[truncated]` : text,
				});
		} catch {
			// Missing or unreadable: the prompt goes without it.
		}
	}
	return files;
}

export function createPromptExtension(
	home: string,
	folderless: (conversation: unknown) => boolean,
	render: ReturnType<typeof promptRenderer>,
) {
	return defineExtension({
		name: "argonium-prompt",
		sections: [
			section("role", (input) => render(input).role, { tag: false }),
			section("model", ({ agent }) => {
				// Provider IDs can be private account labels. Only identify the active model, not the account.
				const id = agent.model?.modelId;
				if (id && /^[\w./:+@-]{1,200}$/.test(id)) return `You are powered by the model ${id}.`;
			}),
			section("environment", (input) => {
				const cwd = input.env?.cwd;
				return [
					...(folderless(input.conversationId)
						? [
								"No project is open. Use the session directory for any files. Do not look for a project elsewhere unless asked.",
							]
						: []),
					...(cwd
						? [`Working directory: ${cwd}`, `Git repository: ${existsSync(join(cwd, ".git")) ? "yes" : "no"}`]
						: []),
					`Platform: ${platform()} ${release()}`,
					`Date: ${new Date().toISOString().slice(0, 10)}`,
				].join("\n");
			}),
			section("project-instructions", (input) => {
				const files = input.env?.cwd ? instructionFiles(input.env.cwd, home, folderless(input.conversationId)) : [];
				if (files.length === 0) return undefined;
				return files.map((file) => `# ${file.path}\n\n${file.text}`).join("\n\n");
			}),
		],
	});
}
