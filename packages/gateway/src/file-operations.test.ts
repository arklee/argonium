import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { policyFor } from "./exec/policy.ts";
import { fileDenial, fileOperation, insideWorkspace } from "./file-operations.ts";
import { needsApproval } from "./permissions.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
	const root = mkdtempSync(join(tmpdir(), "argonium-files-"));
	roots.push(root);
	const cwd = join(root, "work");
	const home = join(root, "gateway");
	mkdirSync(join(cwd, ".git", "hooks"), { recursive: true });
	mkdirSync(home);
	return { root, cwd, home, policy: policyFor({ mode: "workspace-write", cwd, home }) };
}

it.each(["edit", "write"])("uses the execution path for %s, including URL and @ paths", (name) => {
	const { cwd, root, home, policy } = setup();
	const call = (path: string) => ({ name, arguments: { path } });
	for (const path of ["@../outside", pathToFileURL(join(root, "outside")).href]) {
		expect(needsApproval(call(path), "workspace-write", cwd, [])).toBe(true);
	}
	const denial = (path: string) => fileDenial(fileOperation(call(path), cwd)!, policy);
	expect(denial(pathToFileURL(join(home, "secret")).href)).toMatch(/protected/);
	expect(denial(".git/hooks/post-checkout")).toMatch(/protected/);
	expect(denial("src/new")).toBeUndefined();
	expect(fileDenial(fileOperation(call("file"), cwd)!, { ...policy, mode: "read-only" })).toMatch(/Read-only/);
});

it("checks every target against the workspace, hard limits and links", () => {
	const { cwd, root, home, policy } = setup();
	const first = join(cwd, "file");
	writeFileSync(first, "original");
	const both = (path: string) => ({ kind: "change" as const, paths: [first, path], planEligible: false });
	expect(insideWorkspace(both(join(root, "outside")), cwd)).toBe(false);
	expect(fileDenial(both(join(home, "secret")), policy)).toMatch(/protected/);
	const alias = join(cwd, "alias");
	symlinkSync(join(home, "missing"), alias);
	expect(fileDenial(both(alias), policy)).toMatch(/link/);
	rmSync(alias);
	linkSync(first, alias);
	expect(fileDenial(both(alias), policy)).toMatch(/link/);
});
