/**
 * Which tool calls wait for the user. Where shell commands are sandboxed (exec/sandbox.ts) they run at once in
 * "workspace-write" and "read-only", held to the mode by the operating system, and only a command the model asks to
 * run outside the sandbox waits. Without a sandbox the modes are about asking:
 *   "full-access"      nothing asks;
 *   "workspace-write"  reading, and changing files inside the session's directory, run at once; shell commands and
 *                      changes elsewhere ask;
 *   "read-only"        only reading runs at once.
 * A call that would ask runs at once when a rule covers it: a saved "always allow" rule, or one granted for the
 * session. A shell command is judged part by part (`a && b | c`): it runs at once when every part is either covered
 * by a rule or only reads (`ls`, `cat`, `git status`, …). A command this file cannot take apart safely (substitution,
 * redirection to a file, control flow) always asks, and offers no rule.
 */

import type { PermissionMode, PermissionRule } from "@argonium/shared";
import { changesFiles, fileOperation, insideWorkspace } from "./file-operations.ts";

// The job tools act only on what the session itself started.
const READ_ONLY_TOOLS = new Set(["read", "ls", "find", "grep", "job_output", "job_list", "job_kill"]);
const SHELL_TOOLS = new Set(["bash", "powershell"]);

export interface ToolCallCheck {
	name: string;
	arguments: unknown;
}

const commandOf = (call: ToolCallCheck) => {
	const command = (call.arguments as { command?: unknown } | undefined)?.command;
	return SHELL_TOOLS.has(call.name) && typeof command === "string" ? command.trim() : undefined;
};

/**
 * The simple commands of a command line, each as its words, or undefined when it uses shell syntax beyond words,
 * quotes and `;` `&&` `||` `|`. Quoted text stays one word; redirection is accepted only to /dev/null or between
 * file descriptors.
 */
export function commandParts(command: string): string[][] | undefined {
	const parts: string[][] = [];
	let words: string[] = [];
	let word: string | undefined;
	const endWord = () => {
		if (word !== undefined) words.push(word);
		word = undefined;
	};
	const endPart = () => {
		endWord();
		if (words.length === 0) return false;
		parts.push(words);
		words = [];
		return true;
	};
	for (let i = 0; i < command.length; i++) {
		const char = command[i]!;
		if (char === "'") {
			const end = command.indexOf("'", i + 1);
			if (end === -1) return undefined;
			word = (word ?? "") + command.slice(i + 1, end);
			i = end;
		} else if (char === '"') {
			const end = command.indexOf('"', i + 1);
			if (end === -1) return undefined;
			const text = command.slice(i + 1, end);
			if (/[`\\]|\$\(/.test(text)) return undefined;
			word = (word ?? "") + text;
			i = end;
		} else if (char === " " || char === "\t") endWord();
		else if (char === ";" || char === "\n") {
			if (!endPart() && char === ";") return undefined;
		} else if (char === "&" || char === "|") {
			if (command[i + 1] === char) i++;
			else if (char === "&") return undefined;
			if (!endPart()) return undefined;
		} else if (char === ">" || char === "<") {
			const harmless = /^(>\s*\/dev\/null|>&[012])(?=[\s;&|]|$)/.exec(command.slice(i));
			if (!harmless || (word !== undefined && !/^[012]$/.test(word))) return undefined;
			word = undefined;
			i += harmless[0].length - 1;
		} else if ("`$(){}\\*?[]~#!".includes(char) && !(char === "$" && /^\$\w/.test(command.slice(i)))) {
			// Globs and `~` are harmless to read-only commands but change what a rule's prefix means; `$VAR` stays a word.
			if ("*?[]~".includes(char)) word = (word ?? "") + char;
			else return undefined;
		} else word = (word ?? "") + char;
	}
	endPart();
	if (parts.some((part) => SHELL_KEYWORDS.has(part[0]!) || part[0]!.includes("="))) return undefined;
	return parts.length > 0 ? parts : undefined;
}

const SHELL_KEYWORDS = new Set([
	"if",
	"then",
	"else",
	"elif",
	"fi",
	"for",
	"while",
	"until",
	"do",
	"done",
	"case",
	"esac",
	"function",
	"eval",
	"exec",
	"source",
	".",
	"sudo",
	"xargs",
	"env",
	"nohup",
	"time",
	"command",
]);

/** Programs that only read, whatever their arguments. */
const READ_ONLY_PROGRAMS = new Set([
	..."pwd ls cat head tail wc grep egrep fgrep stat du df which whoami uname basename dirname realpath readlink cd test [ diff cmp nl cut tr jq".split(
		" ",
	),
]);
/**
 * Programs that read unless given one of these arguments: the ones that write a file or run another program. Short
 * options can be bundled (`sort -ro out`) and GNU long options abbreviated (`--out`), so the patterns match both.
 */
const READ_ONLY_UNLESS: Record<string, RegExp> = {
	find: /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fprint0|fls)/,
	fd: /^(-[a-zA-Z]*[xX]|--exec)/,
	rg: /^(--pre|--hostname-bin|--search-zip|-[a-zA-Z]*z)/,
	sort: /^(-[a-zA-Z]*[oT]|--o|--comp|--t)/,
	tree: /^(-o|--output)/,
	file: /^(-[a-zA-Z]*C|--comp)/,
};
/** `date` prints the time only when every argument is a format or a display option; anything else can set the clock. */
const DATE_DISPLAY = /^(\+.*|-u|--utc|--universal|-R|--rfc-[\w=-]+|-I\w*|--iso-8601(=\w+)?)$/;
/** Arguments that make a reading git command write a file or run a configured program. */
const GIT_NOT_READING = /^(--out|--ext|--textc|--filt|--open|-O)/;
/** git subcommands that only read; `branch`, `remote`, `stash` and `tag` only in their listing forms. */
const GIT_READ = new Set(
	"status diff log show rev-parse ls-files ls-tree blame describe shortlog cat-file grep merge-base".split(" "),
);
const GIT_LIST: Record<string, RegExp> = {
	branch: /^(-a|-r|-v|-vv|--all|--list|--show-current|--remotes)$/,
	remote: /^(-v|show|get-url)$/,
	stash: /^(list|show)$/,
	tag: /^(-l|--list)$/,
};

function readsOnly(words: string[]): boolean {
	const [program, ...args] = words as [string, ...string[]];
	if (READ_ONLY_PROGRAMS.has(program)) return true;
	if (program === "date") return args.every((arg) => DATE_DISPLAY.test(arg));
	const unless = READ_ONLY_UNLESS[program];
	if (unless) return !args.some((arg) => unless.test(arg));
	if (program === "git") {
		// Options before the subcommand (`-C dir`, `-c key=value`) can run anything; only the plain form is read here.
		const [sub, ...rest] = args;
		if (sub === undefined) return false;
		if (GIT_READ.has(sub)) return !rest.some((arg) => GIT_NOT_READING.test(arg));
		const listing = GIT_LIST[sub];
		return (
			listing !== undefined && (sub === "stash" ? rest.length > 0 : true) && rest.every((arg) => listing.test(arg))
		);
	}
	return false;
}

/** The model asked for this shell command to run outside the sandbox. */
export const wantsOut = (call: ToolCallCheck) =>
	SHELL_TOOLS.has(call.name) && (call.arguments as { unsandboxed?: unknown } | undefined)?.unsandboxed === true;

/** Whether a shell command only reads: every part of it does, and it uses no syntax this file cannot take apart. */
export function readOnlyCommand(command: string): boolean {
	return commandParts(command)?.every(readsOnly) ?? false;
}

const partCovered = (rule: PermissionRule, words: string[]) => {
	const text = words.join(" ");
	return text === rule.command || text.startsWith(`${rule.command} `);
};

/** A rule covers its tool; with `command`, only simple commands equal to it or starting with it and a space. */
export function ruleCovers(rule: PermissionRule, call: ToolCallCheck): boolean {
	if (rule.tool !== call.name) return false;
	if (rule.command === undefined) return true;
	const command = commandOf(call);
	// A rule for `npm test` must not let `npm test; rm -rf ~` through.
	const parts = command === undefined ? undefined : commandParts(command);
	return parts?.length === 1 && partCovered(rule, parts[0]!);
}

export function needsApproval(
	call: ToolCallCheck,
	mode: PermissionMode,
	cwd: string,
	rules: readonly PermissionRule[],
	/** Shell commands are held to the mode by the operating system (exec/sandbox.ts). */
	sandboxed = false,
): boolean {
	if (mode === "full-access" || READ_ONLY_TOOLS.has(call.name)) return false;
	// Input can run new commands in a previously approved, possibly unsandboxed shell.
	if (call.name === "job_input") return true;
	if (rules.some((rule) => rule.tool === call.name && rule.command === undefined)) return false;
	const command = commandOf(call);
	if (command !== undefined) {
		const leaving = sandboxed && wantsOut(call);
		// Inside the sandbox a command can do no more than the mode allows: nothing to ask.
		if (sandboxed && !leaving) return false;
		const parts = commandParts(command);
		if (!parts) return true;
		const commandRules = rules.filter((rule) => rule.tool === call.name && rule.command !== undefined);
		// Outside the sandbox even a reading command reaches what the sandbox hides: only a rule lets it through.
		return !parts.every(
			(words) => (!leaving && readsOnly(words)) || commandRules.some((rule) => partCovered(rule, words)),
		);
	}
	if (mode === "workspace-write" && changesFiles(call.name)) {
		try {
			const operation = fileOperation(call, cwd);
			return !operation || !insideWorkspace(operation, cwd);
		} catch {
			return true;
		}
	}
	return true;
}

/**
 * The rule "allow for this session" and "always allow" would save: for a shell command, the program and subcommand of
 * its first part that does not only read; the whole tool for other tools. None for a command that cannot be taken
 * apart: nothing shorter than the command itself would describe it, and it would never match again.
 */
export function suggestRule(call: ToolCallCheck): PermissionRule | undefined {
	if (call.name === "job_input") return;
	const command = commandOf(call);
	if (command === undefined) return SHELL_TOOLS.has(call.name) ? undefined : { tool: call.name };
	const words = commandParts(command)?.find((part) => !readsOnly(part));
	if (!words) return undefined;
	const prefix = words.slice(0, words[1] && /^[a-z][\w:-]*$/i.test(words[1]) ? 2 : 1).join(" ");
	return { tool: call.name, command: prefix };
}

export function changeRules(rules: PermissionRule[], rule: PermissionRule, add: boolean) {
	const matches = (other: PermissionRule) => rule.tool === other.tool && rule.command === other.command;
	if (add) return rules.some(matches) ? rules : [...rules, rule];
	return rules.filter((other) => !matches(other));
}

export function grantLabel(rule: PermissionRule): string {
	return rule.command === undefined ? `Every ${rule.tool} call` : `Commands starting with "${rule.command}"`;
}
