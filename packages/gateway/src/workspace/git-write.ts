import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { GitStatus, MethodParams, MethodResult } from "@argonium/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { processLock } from "@earendil-works/chord/workers";
import { RequestError } from "../server.ts";
import { gitDirs, gitStatus, runGit, validatePath, validateRoot } from "./git.ts";

type Write = MethodParams<"git.write">;
const pending = new Map<string, Promise<void>>();

function validText(value: unknown): value is string {
	return typeof value === "string" && !!value && !value.includes("\0") && Buffer.from(value).toString() === value;
}

function validate(params: Write) {
	if (
		!validText(params?.sessionId) ||
		!validText(params.repoRoot) ||
		!isAbsolute(params.repoRoot) ||
		typeof params.revision !== "string" ||
		!/^[a-f0-9]{64}$/.test(params.revision)
	)
		throw new RequestError("bad_request", "Invalid Git write request");
	if (params.action === "commit") {
		if (
			"paths" in params ||
			!validText(params.message) ||
			!params.message.trim() ||
			Buffer.byteLength(params.message) > 64 * 1024
		)
			throw new RequestError("bad_request", "Expected a non-empty commit message up to 64 KiB");
		return;
	}
	if (
		(params.action !== "stage" && params.action !== "unstage") ||
		"message" in params ||
		!Array.isArray(params.paths) ||
		!params.paths.length ||
		params.paths.length > 2000 ||
		new Set(params.paths).size !== params.paths.length
	)
		throw new RequestError("bad_request", "Expected distinct paths to stage or unstage");
	for (const path of params.paths) {
		if (!validText(path) || path.includes("\uFFFD") || path.endsWith("/"))
			throw new RequestError("bad_request", "Invalid Git path");
		validatePath(path);
	}
}

function selectedPaths(status: GitStatus, params: Exclude<Write, { action: "commit" }>) {
	const stage = params.action === "stage";
	const selected = new Set(params.paths);
	const eligible = new Set<string>();
	for (const file of status.files) {
		if (!selected.has(file.path) || !(stage ? file.untracked || file.unstaged : file.staged)) continue;
		eligible.add(file.path);
		// A staged rename with further edits only needs the destination when staging.
		if ((stage ? file.unstaged : file.staged) === "renamed") {
			if (!file.origPath || file.origPath.includes("\uFFFD"))
				throw new RequestError("conflict", "Invalid rename source");
			validatePath(file.origPath);
			eligible.add(file.origPath);
		}
	}
	if (params.paths.some((path) => !eligible.has(path)))
		throw new RequestError("conflict", "Path is not available for this action");
	return eligible;
}

async function apply(root: string, params: Write): Promise<MethodResult<"git.write">> {
	const status = await gitStatus({ repoRoot: root });
	if (status.root !== root || status.revision !== params.revision)
		throw new RequestError("conflict", "Git status changed; refresh before retrying");
	if (!status.branch || status.operation || status.truncated || status.files.some((f) => f.conflicted || f.submodule))
		throw new RequestError("conflict", "Cannot write in the current repository state");
	if (params.action === "commit") {
		if (!status.files.some((f) => f.staged)) throw new RequestError("conflict", "Nothing staged to commit");
		await runGit(root, ["commit", "--quiet", "--file=-"], { input: params.message });
		return { head: (await runGit(root, ["rev-parse", "--verify", "HEAD"])).stdout.trim() };
	}
	const paths = selectedPaths(status, params);
	const input = `${[...paths].join("\0")}\0`;
	if (params.action === "stage") {
		await Promise.all(
			[...paths].map(async (path) => {
				const entry = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => {
					if (error.code !== "ENOENT") throw error;
				});
				if (entry && !entry.isFile() && !entry.isSymbolicLink())
					throw new RequestError("conflict", "Cannot stage a directory or special file");
			}),
		);
		// Exact index entries, not recursive pathspecs even if a file becomes a directory.
		await runGit(root, ["update-index", "--add", "--remove", "-z", "--stdin"], { input });
	} else if (!status.head) {
		await runGit(root, ["update-index", "--force-remove", "-z", "--stdin"], { input });
	} else {
		// A literal reset can still replace an ancestor or descendants in a file/directory swap.
		const staged = new Set<string>();
		for (const { path, origPath, staged: kind } of status.files) {
			if (!kind) continue;
			staged.add(path);
			if (kind === "renamed" && origPath) staged.add(origPath);
		}
		for (const path of staged) {
			for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
				const parent = path.slice(0, i);
				if (staged.has(parent) && paths.has(parent) !== paths.has(path))
					throw new RequestError("conflict", "Reset would affect other files");
			}
		}
		await runGit(root, ["reset", "--quiet", "--pathspec-from-file=-", "--pathspec-file-nul", "HEAD"], { input });
	}
	return {};
}

export async function gitWrite(
	params: Write,
	recheck?: () => boolean,
	shared = false,
): Promise<MethodResult<"git.write">> {
	validate(params);
	const root = await validateRoot(params.repoRoot);
	if (root !== params.repoRoot) throw new RequestError("conflict", "Repository path changed");
	const common = await realpath((await gitDirs(root)).common);
	const result = (pending.get(common) ?? Promise.resolve()).then(async () => {
		// Different project paths and linked worktrees can share one Git common directory.
		const lock = shared ? await processLock(`argonium:git:${common}`, BACKGROUND_CONTEXT) : undefined;
		try {
			if (recheck && !recheck()) throw new RequestError("forbidden", "No longer authorized to modify this repository");
			return await apply(root, params);
		} finally {
			await lock?.release();
		}
	});
	const tail = result.then(
		() => {},
		() => {},
	);
	pending.set(common, tail);
	try {
		return await result;
	} finally {
		if (pending.get(common) === tail) pending.delete(common);
	}
}
