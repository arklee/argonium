/**
 * What a session's work may touch. The one place that answers it: the shell, background jobs, the file tools and
 * scripts all ask here, so they cannot disagree (docs/harness-execution-design.md).
 *
 * The policy is made of plain paths. `sandbox.ts` turns it into what the operating system enforces on a command;
 * `canRead` is the same answer for the file tools, which run inside the gateway and are held to it by a check.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { PermissionMode } from "@argonium/shared";

export interface ExecPolicy {
	mode: PermissionMode;
	cwd: string;
	/** Folders the work may change: the project, scratch space, and the caches build tools keep. */
	writableRoots: string[];
	/** Inside a writable root and still not to be changed: what would run later with the user's authority. */
	writeDeny: string[];
	/** Never readable, whatever else is granted: the gateway's own data and the user's keys. */
	readDeny: string[];
	network: "open" | "deny";
}

/** Keys and tokens other programs keep under the home directory. */
const SECRETS = [".ssh", ".aws", ".config/gcloud", ".azure", ".kube", ".docker/config.json", ".netrc", ".gnupg"];
export const protectedPaths = (home: string, userHome = homedir()) => [
	home,
	...SECRETS.map((path) => join(userHome, path)),
];
/** Where package managers download to; without them an install fails for no reason a model can see. */
const CACHES = [
	".npm",
	".cache",
	"Library/Caches",
	".pnpm-store",
	".yarn",
	".bun/install/cache",
	".cargo/registry",
	".cargo/git",
	"go/pkg/mod",
];

/** The path with links resolved, as far as it exists: what the operating system will see. */
export function canonical(path: string): string {
	const absolute = resolve(path);
	try {
		return realpathSync(absolute);
	} catch {
		const parent = dirname(absolute);
		return parent === absolute ? absolute : join(canonical(parent), absolute.slice(parent.length));
	}
}

export const within = (path: string, root: string) =>
	path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

/** The folder a working tree's repository lives in: `.git`, or for a worktree the repository it shares. */
function gitDirOf(cwd: string): string | undefined {
	const dotGit = join(cwd, ".git");
	if (!existsSync(dotGit)) return undefined;
	try {
		const pointer = /^gitdir:\s*(.+)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
		if (!pointer) return dotGit;
		const own = resolve(cwd, pointer.trim());
		const common = join(own, "commondir");
		return canonical(existsSync(common) ? resolve(own, readFileSync(common, "utf8").trim()) : own);
	} catch {
		// A directory: an ordinary repository.
		return dotGit;
	}
}

export function policyFor(session: { mode: PermissionMode; cwd: string; home: string; userHome?: string }): ExecPolicy {
	const userHome = session.userHome ?? homedir();
	const cwd = canonical(session.cwd);
	const unique = (paths: string[]) => [...new Set(paths.map(canonical))];
	const git = gitDirOf(cwd);
	const writableRoots =
		session.mode === "read-only"
			? []
			: unique([
					cwd,
					// A worktree keeps its history in the repository it was made from; a commit writes there.
					...(git && !within(git, cwd) ? [git] : []),
					...(process.platform === "win32" ? [] : [tmpdir(), "/tmp", "/private/tmp"]),
					...CACHES.map((path) => join(userHome, path)),
				]);
	return {
		mode: session.mode,
		cwd,
		writableRoots,
		// Git runs these as the user, outside any sandbox, on their next commit. Where there is no repository yet there is
		// nothing to protect, and `git init` has to be able to make one.
		writeDeny: git ? unique([join(git, "hooks")]) : [],
		// A project cannot be hidden from its own session: one that lies in a protected folder stays readable.
		readDeny: unique(protectedPaths(session.home, userHome)).filter((deny) => !within(cwd, deny)),
		network: session.mode === "read-only" ? "deny" : "open",
	};
}

/** Whether the file tools may read `path` under `policy`. Full access is held to nothing. */
export function canRead(policy: ExecPolicy, path: string): boolean {
	if (policy.mode === "full-access") return true;
	const target = canonical(resolve(policy.cwd, path));
	return !policy.readDeny.some((deny) => within(target, deny));
}
