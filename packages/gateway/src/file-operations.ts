import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { canonical, canRead, type ExecPolicy, within } from "./exec/policy.ts";
import { PATCH, patchOperation } from "./patch.ts";
import type { ToolCallCheck } from "./permissions.ts";

export const FILE_VERSIONS = "argonium.change.versions";

export interface FileOperation {
	kind: "read" | "change";
	/** All absolute targets, including both sides of a move. */
	paths: string[];
	/** Only ordinary single-file reads, creates and updates can use the plan exception. */
	planEligible: boolean;
}

export function changesFiles(name: string) {
	return name === "write" || name === "edit" || name === PATCH;
}

/** Match NodeExecutionEnv. A write always uses the literal name, including @ and Unicode spaces. */
export function fileToolPath(cwd: string, path: string) {
	if (path.startsWith("file://")) path = fileURLToPath(path);
	if (!path || path.includes("\0")) throw new Error("Invalid file path.");
	if (path === "~") path = homedir();
	else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\")))
		path = join(homedir(), path.slice(2));
	return resolve(cwd, path);
}

/** Select Pi's read/edit spelling once, before policy, preview and durable intent. Never vary the cwd. */
export function existingFileSpelling(cwd: string, raw: string) {
	const path = raw.startsWith("file://") ? fileURLToPath(raw) : raw;
	const plain = path.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
	const variants = (name: string) => {
		const nfd = name.normalize("NFD");
		return [name, name.replace(/ (AM|PM)\./gi, "\u202F$1."), nfd, name.replace(/'/g, "’"), nfd.replace(/'/g, "’")];
	};
	const names = new Set([...variants(path), ...variants(plain)]);
	if (names.size === 1) return raw;
	for (const name of names) {
		// Even a dangling link takes precedence over another spelling.
		if (lstatSync(fileToolPath(cwd, name), { throwIfNoEntry: false })) return name === path ? raw : name;
	}
	return raw;
}

/** If an approved file disappears, don't let Pi retry a different spelling at execution time. */
export function exactFileTool(tool: ToolRegistration): ToolRegistration {
	return {
		...tool,
		async execute(args, api, ctx) {
			const path = (args as { path: string }).path;
			if (!api.env) throw new Error("Missing file environment.");
			const env = api.env;
			const target = await env.absolutePath(path, ctx);
			if (!target.ok) throw target.error;
			const pinned: typeof env = Object.create(env);
			pinned.absolutePath = async (name) => {
				// Pi also resolves the absolute name when acquiring the edit queue.
				if (name !== path && name !== target.value) throw new Error("File target changed. Retry the operation.");
				return target;
			};
			const result = await tool.execute(args, { ...api, env: pinned }, ctx);
			// The assistant entry retains the original spelling, even after the gate replaced it.
			if (result.kind || result.isError) return result;
			return { ...result, details: { ...(result.details as object), filePath: path } };
		},
	};
}

export function fileOperation(call: ToolCallCheck, cwd: string): FileOperation | undefined {
	if (call.name === PATCH) return patchOperation(call.arguments, cwd);
	const read = call.name === "read";
	if (!read && !changesFiles(call.name)) return;
	const path = (call.arguments as { path?: unknown } | undefined)?.path;
	if (typeof path !== "string") throw new Error("Expected a file path.");
	return { kind: read ? "read" : "change", paths: [fileToolPath(cwd, path)], planEligible: true };
}

export function insideWorkspace(operation: FileOperation, cwd: string) {
	const root = canonical(cwd);
	return operation.paths.every((path) => within(canonical(path), root));
}

/** Hard limits apply before any preview or approval, even for a remembered grant. */
export function fileDenial(operation: FileOperation, policy: ExecPolicy): string | undefined {
	if (policy.mode === "full-access") return;
	const writing = operation.kind === "change";
	if (writing && policy.mode === "read-only") return "Read-only mode does not permit file changes.";
	for (const path of operation.paths) {
		if (!canRead(policy, path)) return `${path} is protected: it holds keys or the gateway's own data.`;
		if (!writing) continue;
		const target = canonical(path);
		if (policy.writeDeny.some((deny) => within(target, deny))) return `${path} is protected from writes.`;
		// A dangling symlink has no realpath and can redirect creation. Multiple links can alias protected data.
		for (let ancestor = path; ; ancestor = dirname(ancestor)) {
			const stat = lstatSync(ancestor, { throwIfNoEntry: false });
			if (stat) {
				if (stat.isSymbolicLink() && !existsSync(ancestor)) return `Cannot write through a dangling link: ${ancestor}`;
				if (ancestor === path && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)))
					return `Cannot change a linked file: ${path}`;
				break;
			}
			if (ancestor === dirname(ancestor)) break;
		}
	}
}
