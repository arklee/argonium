import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { canonical, policyFor, within } from "../src/exec/policy.ts";

// A checkout (and even HOME) can be under TMPDIR, where workspace-write permits writes.
export function outsideWorkspace(project: string, home: string): string {
	const policy = policyFor({ mode: "workspace-write", cwd: project, home });
	const roots = [...policy.writableRoots, ...policy.readDeny];
	const parents = process.platform === "win32" ? [homedir()] : ["/var/tmp", homedir(), process.cwd()];
	for (const parent of parents) {
		if (roots.some((root) => within(canonical(parent), root))) continue;
		let dir: string;
		try {
			dir = mkdtempSync(join(parent, ".argonium-outside-"));
		} catch {
			continue;
		}
		const path = canonical(dir);
		if (!roots.some((root) => within(path, root))) return path;
		rmSync(dir, { recursive: true });
	}
	throw new Error("Sandbox test needs a writable fixture directory outside the project and temporary roots");
}

export function shellPath(path: string): string {
	return `'${path.replaceAll("'", "'\\''")}'`;
}
