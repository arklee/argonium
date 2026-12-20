import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { access, lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import type {
	FileDiff,
	GitChangeKind,
	GitFileStatus,
	GitStatus,
	GlobalEvent,
	MethodParams,
	MethodResult,
} from "@argonium/shared";
import { RequestError } from "../server.ts";

const MAX_OUTPUT = 4 * 1024 * 1024;
const MAX_DIFF = 1024 * 1024;
const MAX_COMMIT_FILES = 10_000;
export function gitEnvironment(): NodeJS.ProcessEnv {
	const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
	for (const key of [
		"GIT_DIR",
		"GIT_WORK_TREE",
		"GIT_COMMON_DIR",
		"GIT_INDEX_FILE",
		"GIT_OBJECT_DIRECTORY",
		"GIT_ALTERNATE_OBJECT_DIRECTORIES",
		"GIT_NAMESPACE",
		"GIT_ICASE_PATHSPECS",
		"GIT_GLOB_PATHSPECS",
		"GIT_NOGLOB_PATHSPECS",
	])
		delete (env as NodeJS.ProcessEnv)[key];
	return env;
}

/** A single bounded, shell-free Git invocation. Only diffs may return partial output. */
export function runGit(
	root: string,
	args: string[],
	options: { input?: string; diff?: boolean; allowOne?: boolean; maxBuffer?: number } = {},
): Promise<{ stdout: string; truncated: boolean }> {
	return new Promise((accept, reject) => {
		const child = execFile(
			"git",
			[
				"-C",
				root,
				"--no-optional-locks",
				...(args[0] === "check-ignore" ? [] : ["--literal-pathspecs"]),
				"-c",
				"core.quotepath=off",
				...args,
			],
			{
				env: gitEnvironment(),
				timeout: 10_000,
				maxBuffer: options.maxBuffer ?? MAX_OUTPUT,
				encoding: "utf8",
				windowsHide: true,
			},
			(error, stdout) => {
				const truncated = error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
				if (!error || (options.allowOne && error.code === 1) || (options.diff && truncated))
					accept({ stdout, truncated });
				else reject(error);
			},
		);
		child.stdin?.on("error", () => {});
		child.stdin?.end(options.input);
	});
}
let installed: boolean | undefined;
/** Whether a `git` executable can be run; checked once. */
export function gitInstalled(): boolean {
	if (installed === undefined) {
		try {
			execFileSync("git", ["--version"], { stdio: "ignore", timeout: 10_000, windowsHide: true });
			installed = true;
		} catch {
			installed = false;
		}
	}
	return installed;
}

/** One check-ignore call for the entire directory; outside Git (or without Git), no filtering. */
export async function ignoredEntries(root: string, paths: string[]): Promise<Set<string>> {
	if (!paths.length) return new Set();
	try {
		const { stdout } = await runGit(root, ["check-ignore", "--stdin", "-z"], {
			input: `${paths.join("\0")}\0`,
			allowOne: true,
		});
		return new Set(stdout.split("\0").filter(Boolean));
	} catch {
		return new Set();
	}
}
async function exists(path: string): Promise<boolean> {
	return access(path).then(
		() => true,
		() => false,
	);
}
async function topLevel(path: string): Promise<string> {
	return realpath((await runGit(path, ["rev-parse", "--show-toplevel"])).stdout.replace(/\r?\n$/, ""));
}
export async function validateRoot(root: string): Promise<string> {
	try {
		const canonical = await realpath(root);
		if (!(await stat(canonical)).isDirectory() || (await topLevel(canonical)) !== canonical) throw new Error();
		return canonical;
	} catch {
		throw new RequestError("not_found", `Not a repository root: ${root}`);
	}
}
export function validatePath(path: string | undefined): void {
	if (
		path !== undefined &&
		(!path || path.includes("\0") || isAbsolute(path) || win32.isAbsolute(path) || path.split(/[\\/]/).includes(".."))
	) {
		throw new RequestError("bad_request", "Path must be relative to the repository and cannot contain '..'");
	}
}
function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function gitRepositories({
	cwd,
	scanSubdirs = false,
}: MethodParams<"git.repositories">): Promise<MethodResult<"git.repositories">> {
	let start: string;
	try {
		start = await realpath(cwd);
		if (!(await stat(start)).isDirectory()) throw new Error();
	} catch {
		throw new RequestError("not_found", `Not a directory: ${cwd}`);
	}
	const repositories: MethodResult<"git.repositories">["repositories"] = [];
	const containing = await topLevel(start).catch(() => undefined);
	if (containing) repositories.push({ root: containing, label: "", containsCwd: true });
	let truncated = false;
	async function scan(dir: string, depth: number): Promise<void> {
		if (depth >= 2 || truncated) return;
		const children = (await readdir(dir, { withFileTypes: true }).catch(() => []))
			.filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
			.sort((a, b) => a.name.localeCompare(b.name));
		const ignored = await ignoredEntries(
			dir,
			children.map((e) => `${e.name}/`),
		);
		for (const child of children) {
			if (ignored.has(`${child.name}/`)) continue;
			const path = join(dir, child.name);
			if (await exists(join(path, ".git"))) {
				const root = await validateRoot(path).catch(() => undefined);
				if (root && !repositories.some((r) => r.root === root)) {
					if (repositories.length === 20) {
						truncated = true;
						return;
					}
					repositories.push({ root, label: relative(start, path).split(sep).join("/"), containsCwd: false });
				}
			}
			await scan(path, depth + 1);
			if (truncated) return;
		}
	}
	if (scanSubdirs) {
		await scan(start, 0);
	}
	repositories.sort((a, b) => Number(b.containsCwd) - Number(a.containsCwd) || a.label.localeCompare(b.label));
	return { repositories, ...(truncated ? { truncated: true } : {}) };
}

const kinds: Record<string, GitChangeKind> = {
	A: "added",
	M: "modified",
	D: "deleted",
	R: "renamed",
	C: "copied",
	T: "typechange",
};
export function parseGitStatus(root: string, output: string): GitStatus {
	const result: GitStatus = { root, files: [] };
	const records = output.split("\0");
	for (let i = 0; i < records.length; i++) {
		const line = records[i] ?? "";
		if (line.startsWith("# branch.head ")) {
			const value = line.slice(14);
			if (value !== "(detached)") result.branch = value;
		} else if (line.startsWith("# branch.oid ")) {
			const value = line.slice(13);
			if (value !== "(initial)") result.head = value.slice(0, 7);
		} else if (line.startsWith("# branch.upstream ")) result.upstream = line.slice(18);
		else if (line.startsWith("# branch.ab ")) {
			const [, ahead, behind] = /^# branch.ab \+(\d+) -(\d+)$/.exec(line) ?? [];
			result.ahead = Number(ahead);
			result.behind = Number(behind);
		} else if (line.startsWith("? ")) result.files.push({ path: line.slice(2), untracked: true });
		else if (/^[12u] /.test(line)) {
			const fields = line.split(" ");
			const type = fields[0];
			const xy = fields[1] ?? "..";
			const file: GitFileStatus = { path: fields.slice(type === "1" ? 8 : type === "2" ? 9 : 10).join(" ") };
			if (type === "u") file.conflicted = true;
			else {
				if (kinds[xy[0] ?? ""]) file.staged = kinds[xy[0] ?? ""];
				if (kinds[xy[1] ?? ""]) file.unstaged = kinds[xy[1] ?? ""];
			}
			if (fields[2]?.startsWith("S") || fields.slice(3, 6).includes("160000")) file.submodule = true;
			if (type === "2") file.origPath = records[++i];
			result.files.push(file);
		}
	}
	return result;
}
export async function gitDirs(root: string): Promise<{ dir: string; common: string }> {
	const { stdout } = await runGit(root, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
	const [dir, common, extra] = stdout.replace(/\r?\n$/, "").split(/\r?\n/);
	if (!dir || !common || extra !== undefined) throw new Error("Cannot locate git directory");
	return { dir, common };
}
async function readStatus(root: string, hash?: ReturnType<typeof createHash>): Promise<GitStatus> {
	const { stdout } = await runGit(root, [
		"status",
		"--porcelain=v2",
		"-z",
		"--branch",
		"--untracked-files=all",
		"--ignore-submodules=none",
	]);
	// Includes full HEAD and index object IDs, unlike the display model.
	hash?.update(stdout);
	const result = parseGitStatus(root, stdout);
	result.files = (
		await Promise.all(
			result.files.map(async (file) =>
				file.untracked && file.path.endsWith("/") && (await exists(join(root, file.path, ".git"))) ? undefined : file,
			),
		)
	).filter((file): file is GitFileStatus => !!file);
	result.files.sort((a, b) => a.path.localeCompare(b.path));
	return result;
}
export async function gitStatus({ repoRoot }: MethodParams<"git.status">, watcher?: GitWatcher): Promise<GitStatus> {
	const root = await validateRoot(repoRoot);
	const hash = createHash("sha256");
	const [result, { dir, common }] = await Promise.all([readStatus(root, hash), gitDirs(root)]);
	if (resolve(dir) !== resolve(common) && basename(common) === ".git") result.worktreeOf = dirname(common);
	const operations = [
		["rebase-merge", "rebase"],
		["rebase-apply", "rebase"],
		["MERGE_HEAD", "merge"],
		["CHERRY_PICK_HEAD", "cherry-pick"],
		["REVERT_HEAD", "revert"],
		["BISECT_LOG", "bisect"],
		["sequencer", "cherry-pick"],
		["REBASE_HEAD", "rebase"],
	] as const;
	for (const [name, operation] of operations)
		if (await exists(join(dir, name))) {
			result.operation = operation;
			hash.update(name);
			break;
		}
	if (result.files.length > 2000) {
		result.files = result.files.slice(0, 2000);
		result.truncated = true;
	} else {
		// Porcelain only describes the index version. Catch further edits to already
		// dirty files without scanning their contents on every background refresh.
		hash.update(JSON.stringify([root, dir, common]));
		const dirty = result.files.filter((file) => (file.untracked || file.unstaged) && file.unstaged !== "deleted");
		let complete = true;
		for (let i = 0; i < dirty.length; i += 32) {
			const stamps = await Promise.all(
				dirty.slice(i, i + 32).map(async (file) => {
					const entry = await lstat(join(root, file.path), { bigint: true }).catch(() => undefined);
					return entry && `${entry.ino}:${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}`;
				}),
			);
			if (stamps.includes(undefined)) {
				complete = false;
				break;
			}
			hash.update(JSON.stringify(stamps));
		}
		if (complete) result.revision = hash.digest("hex");
	}
	watcher?.refresh(root, dir, common);
	return result;
}

/** Decode Git's C-style quoted paths, including octal UTF-8 bytes. */
function unquote(path: string): string {
	if (!path.startsWith('"')) return path;
	const bytes: number[] = [];
	const value = path.slice(1, -1);
	for (let i = 0; i < value.length; ) {
		if (value[i] === "\\") {
			const octal = /^[0-7]{1,3}/.exec(value.slice(i + 1));
			if (octal) {
				bytes.push(Number.parseInt(octal[0], 8));
				i += octal[0].length + 1;
				continue;
			}
			const escaped = value[++i] ?? "";
			bytes.push(
				...Buffer.from(
					({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", a: "\x07" } as Record<string, string>)[escaped] ??
						escaped,
				),
			);
			i++;
		} else {
			const char = String.fromCodePoint(value.codePointAt(i) ?? 0);
			bytes.push(...Buffer.from(char));
			i += char.length;
		}
	}
	return Buffer.from(bytes).toString("utf8");
}
function diffPath(text: string): string {
	const newPath = /^\+\+\+ (.+)$/m.exec(text)?.[1];
	const oldPath = /^--- (.+)$/m.exec(text)?.[1];
	const path = newPath && newPath !== "/dev/null" ? newPath : oldPath;
	if (path) return unquote(path.replace(/\t$/, "")).replace(/^[ab]\//, "");
	const renamed = /^rename to (.+)$/m.exec(text)?.[1] ?? /^copy to (.+)$/m.exec(text)?.[1];
	if (renamed) return unquote(renamed);
	const header = text.split("\n", 1)[0] ?? "";
	const quoted = /^diff --git ("(?:\\.|[^"\\])*") ("(?:\\.|[^"\\])*")$/.exec(header);
	if (quoted?.[2]) return unquote(quoted[2]).replace(/^b\//, "");
	// Binary / mode-only patches may lack +++ and ---; both header paths are identical.
	const names = header.slice("diff --git ".length);
	const middle = (names.length - 1) / 2;
	const oldName = names.slice(0, middle);
	const newName = names.slice(middle + 1);
	if (oldName.startsWith("a/") && newName.startsWith("b/") && oldName.slice(2) === newName.slice(2))
		return newName.slice(2);
	return header.match(/ b\/(.*)$/)?.[1] ?? "";
}
export async function gitDiff({ repoRoot, path, staged }: MethodParams<"git.diff">): Promise<MethodResult<"git.diff">> {
	validatePath(path);
	const root = await validateRoot(repoRoot);
	const args = [
		"diff",
		...(staged ? ["--cached"] : []),
		"--no-color",
		"--no-ext-diff",
		"--no-textconv",
		"--find-renames",
		"--src-prefix=a/",
		"--dst-prefix=b/",
		"--",
		...(path ? [path] : []),
	];
	const output = await runGit(root, args, { diff: true });
	let truncated = output.truncated;
	let budget = MAX_OUTPUT;
	const diffs: FileDiff[] = [];
	function append(stdout: string, forcedPath?: string): void {
		for (const diff of stdout.split(/(?=^diff --git )/m).filter((part) => part.startsWith("diff --git "))) {
			const size = Buffer.byteLength(diff);
			budget -= size;
			const tooLarge = size > MAX_DIFF;
			truncated ||= tooLarge;
			diffs.push({
				path: forcedPath ?? diffPath(diff),
				diff: tooLarge ? "Diff exceeds 1 MiB and was omitted.\n" : diff,
			});
		}
	}
	append(output.stdout);
	if (!staged && !output.truncated) {
		const status = await readStatus(root);
		for (const file of status.files) {
			if (!file.untracked || (path !== undefined && file.path !== path)) continue;
			if (budget <= 0) {
				truncated = true;
				break;
			}
			const extra = await runGit(
				root,
				[
					"diff",
					"--no-index",
					"--no-color",
					"--no-ext-diff",
					"--no-textconv",
					"--find-renames",
					"--",
					"/dev/null",
					file.path,
				],
				{ diff: true, allowOne: true, maxBuffer: budget },
			);
			append(extra.stdout, file.path);
			truncated ||= extra.truncated;
			if (extra.truncated) break;
		}
	}
	return { diffs, ...(truncated ? { truncated: true } : {}) };
}
/** Resolve only a hash, never a user-supplied revision expression or option. */
async function resolveCommit({ repoRoot, hash, path }: MethodParams<"git.commitDiff">) {
	if (typeof hash !== "string" || !/^[0-9a-f]{4,64}$/i.test(hash))
		throw new RequestError("bad_request", "Invalid commit hash");
	validatePath(path);
	const root = await validateRoot(repoRoot);
	let commit: string;
	try {
		commit = (await runGit(root, ["rev-parse", "--verify", `${hash}^{commit}`])).stdout.trim();
	} catch {
		throw new RequestError("not_found", "Commit not found");
	}
	const parents = (await runGit(root, ["rev-list", "--parents", "-n", "1", commit, "--"])).stdout.trim().split(" ");
	const parent = parents[1];
	return { root, commit, parent };
}

// Ignore incomplete final records without splitting large outputs into hundreds of thousands of strings.
function nulRecords(output: string) {
	let cursor = 0;
	return {
		next() {
			const end = output.indexOf("\0", cursor);
			if (end < 0) return undefined;
			const value = output.slice(cursor, end);
			cursor = end + 1;
			return value;
		},
		get done() {
			return cursor === output.length;
		},
	};
}

// Both formats follow the same diff queue. Check the paths before pairing each record.
export function parseCommitFiles(names: string, stats: string) {
	const records = nulRecords(names);
	const counts = nulRecords(stats);
	const files: MethodResult<"git.commitFiles">["files"] = [];
	while (!records.done && files.length < MAX_COMMIT_FILES) {
		const kind = kinds[records.next()?.[0] ?? ""];
		const moved = kind === "renamed" || kind === "copied";
		const origPath = moved ? records.next() : undefined;
		const path = records.next();
		const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(counts.next() ?? "");
		if (
			!kind ||
			!path ||
			!match ||
			(moved ? match[3] !== "" || counts.next() !== origPath || counts.next() !== path : match[3] !== path)
		)
			return { files, truncated: true };
		validatePath(path);
		validatePath(origPath);
		const binary = match[1] === "-";
		files.push({
			path,
			...(origPath ? { origPath } : {}),
			kind,
			binary,
			added: binary ? 0 : Number(match[1]),
			removed: binary ? 0 : Number(match[2]),
		});
	}
	return { files, truncated: !records.done || !counts.done };
}

export async function gitCommitFiles(
	params: MethodParams<"git.commitFiles">,
): Promise<MethodResult<"git.commitFiles">> {
	const { root, commit, parent } = await resolveCommit(params);
	const read = (format: string) =>
		runGit(
			root,
			[
				"diff-tree",
				"--no-commit-id",
				"--root",
				"-r",
				"-M",
				"--no-ext-diff",
				"--no-textconv",
				format,
				"-z",
				...(parent ? [parent] : []),
				commit,
				"--",
			],
			{ diff: true },
		);
	const [names, stats] = await Promise.all([read("--name-status"), read("--numstat")]);
	const { files, truncated } = parseCommitFiles(names.stdout, stats.stdout);
	return {
		hash: commit,
		...(parent ? { parent } : {}),
		files,
		...(truncated || names.truncated || stats.truncated ? { truncated: true } : {}),
	};
}

export async function gitCommitDiff(params: MethodParams<"git.commitDiff">): Promise<MethodResult<"git.commitDiff">> {
	const { path } = params;
	const { root, commit, parent } = await resolveCommit(params);
	const paths = path ? [path] : [];
	if (parent && path) {
		const records = (await runGit(root, ["diff", "--name-status", "-M", "-z", parent, commit, "--"])).stdout.split(
			"\0",
		);
		for (let i = 0; i < records.length; ) {
			const status = records[i++] ?? "";
			const source = records[i++];
			if (status.startsWith("R") || status.startsWith("C")) {
				const destination = records[i++];
				if (destination === path && source) paths.push(source);
			}
		}
	}
	const output = await runGit(
		root,
		[
			...(parent ? ["diff", parent, commit] : ["show", "--format=", "--root", commit]),
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--find-renames",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--",
			...paths,
		],
		{ diff: true },
	);
	let truncated = output.truncated;
	const diffs = output.stdout
		.split(/(?=^diff --git )/m)
		.filter((part) => part.startsWith("diff --git "))
		.map((diff) => {
			const tooLarge = Buffer.byteLength(diff) > MAX_DIFF;
			truncated ||= tooLarge;
			return { path: diffPath(diff), diff: tooLarge ? "Diff exceeds 1 MiB and was omitted.\n" : diff };
		});
	return { hash: commit, ...(parent ? { parent } : {}), diffs, ...(truncated ? { truncated: true } : {}) };
}

export async function gitLog({
	repoRoot,
	limit = 50,
	before,
	path,
}: MethodParams<"git.log">): Promise<MethodResult<"git.log">> {
	if (before !== undefined && !/^[0-9a-f]{4,64}$/i.test(before))
		throw new RequestError("bad_request", "Invalid commit hash");
	if (!Number.isInteger(limit) || limit < 1) throw new RequestError("bad_request", "Invalid log limit");
	limit = Math.min(limit, 200);
	const root = await validateRoot(repoRoot);
	if (path !== undefined && (isAbsolute(path) || win32.isAbsolute(path))) {
		if (path.includes("\0")) throw new RequestError("bad_request", "Invalid path");
		const absolutePath = path;
		let canonical: string;
		try {
			canonical = await realpath(absolutePath).catch(async (error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") throw error;
				return join(await realpath(dirname(absolutePath)), basename(absolutePath));
			});
		} catch {
			throw new RequestError("bad_request", "Cannot resolve path");
		}
		if (!inside(root, canonical)) throw new RequestError("bad_request", "Path is outside repository");
		path = relative(root, canonical).split(sep).join("/");
	}
	validatePath(path);
	// Distinguish an unborn HEAD from a bad pagination cursor or another log error.
	if (
		!(await runGit(root, ["rev-parse", "--verify", "HEAD"]).then(
			() => true,
			() => false,
		))
	)
		return { commits: [], hasMore: false };
	const { stdout } = await runGit(root, [
		"log",
		"-z",
		"--format=%H%x1f%h%x1f%s%x1f%an%x1f%at%x1f%D%x1f%b",
		...(path ? ["--follow", "--name-status"] : ["-n", String(limit + 1)]),
		...(!path && before ? [before, "--skip=1"] : []),
		"--",
		...(path ? [path] : []),
	]);
	if (path) {
		const records = stdout.split("\0");
		const commits: MethodResult<"git.log">["commits"] = [];
		let currentPath = path;
		let pastCursor = !before;
		for (let i = 0; i < records.length && records[i]; ) {
			const [hash = "", shortHash = "", subject = "", authorName = "", at = "0", refs = "", ...bodyParts] = (
				records[i++] ?? ""
			).split("\x1f");
			const body = bodyParts.join("\x1f").trim();
			const commitPath = currentPath;
			while (
				i < records.length &&
				records[i] &&
				!/^[0-9a-f]{40,64}$/i.test((records[i] ?? "").split("\x1f")[0] ?? "")
			) {
				const status = (records[i++] ?? "").replace(/^\n/, "");
				const source = records[i++];
				if (status.startsWith("R") || status.startsWith("C")) {
					const destination = records[i++];
					if (destination === currentPath && source) currentPath = source;
				}
			}
			if (pastCursor)
				commits.push({
					hash,
					shortHash,
					subject,
					...(body ? { body } : {}),
					authorName,
					authoredAt: Number(at) * 1000,
					path: commitPath,
					...(refs ? { refs: refs.split(", ") } : {}),
				});
			else if (hash.startsWith(before?.toLowerCase() ?? "")) pastCursor = true;
			if (commits.length > limit) break;
		}
		return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
	}
	const commits = stdout
		.split("\0")
		.filter(Boolean)
		.map((record) => {
			const [hash = "", shortHash = "", subject = "", authorName = "", at = "0", refs = "", ...bodyParts] =
				record.split("\x1f");
			const body = bodyParts.join("\x1f").trim();
			return {
				hash,
				shortHash,
				subject,
				...(body ? { body } : {}),
				authorName,
				authoredAt: Number(at) * 1000,
				...(refs ? { refs: refs.split(", ") } : {}),
			};
		});
	return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
}

interface WatchedRepo {
	watchers: FSWatcher[];
	expiry: NodeJS.Timeout;
	debounce?: NodeJS.Timeout;
}
export class GitWatcher {
	private readonly repos = new Map<string, WatchedRepo>();
	private disposed = false;
	constructor(
		private readonly emit: (event: GlobalEvent) => void,
		private readonly idleMs = 10 * 60_000,
		private readonly debounceMs = 300,
	) {}
	refresh(root: string, dir: string, common = dir): void {
		if (this.disposed) return;
		const old = this.repos.get(root);
		if (old?.watchers.length) {
			old.expiry.refresh();
			return;
		}
		if (old) this.close(root);
		const entry: WatchedRepo = { watchers: [], expiry: setTimeout(() => this.close(root), this.idleMs) };
		entry.expiry.unref();
		this.repos.set(root, entry);
		for (const target of new Set([dir, common])) {
			// Directory watches survive atomic replacement of HEAD/index/packed-refs.
			try {
				this.addWatch(root, entry, target, true);
			} catch {
				try {
					this.addWatch(root, entry, target, false);
				} catch {
					/* unavailable filesystem */
				}
				void this.watchRefs(root, entry, join(target, "refs"));
			}
		}
	}
	private addWatch(root: string, entry: WatchedRepo, path: string, recursive: boolean): void {
		const watcher = watch(path, { recursive }, () => this.changed(root));
		watcher.on("error", () => {
			watcher.close();
			entry.watchers = entry.watchers.filter((active) => active !== watcher);
		});
		watcher.unref();
		entry.watchers.push(watcher);
	}
	private async watchRefs(root: string, entry: WatchedRepo, path: string): Promise<void> {
		if (this.repos.get(root) !== entry) return;
		try {
			this.addWatch(root, entry, path, false);
		} catch {
			return;
		}
		const children = await readdir(path, { withFileTypes: true }).catch(() => []);
		for (const child of children) if (child.isDirectory()) await this.watchRefs(root, entry, join(path, child.name));
	}
	private changed(root: string): void {
		const entry = this.repos.get(root);
		if (!entry) return;
		clearTimeout(entry.debounce);
		entry.debounce = setTimeout(() => {
			this.emit({ type: "git_changed", repoRoot: root });
		}, this.debounceMs);
		entry.debounce.unref();
	}
	async turnEnded(cwd: string): Promise<void> {
		const canonical = await realpath(cwd).catch(() => resolve(cwd));
		// The repository containing the cwd, and those below it (a directory of several repositories).
		for (const root of this.repos.keys()) if (inside(root, canonical) || inside(canonical, root)) this.changed(root);
	}
	private close(root: string): void {
		const entry = this.repos.get(root);
		if (!entry) return;
		this.repos.delete(root);
		clearTimeout(entry.expiry);
		clearTimeout(entry.debounce);
		for (const watcher of entry.watchers) watcher.close();
	}
	dispose(): void {
		this.disposed = true;
		for (const root of this.repos.keys()) this.close(root);
	}
}
