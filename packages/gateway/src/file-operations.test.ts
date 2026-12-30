import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { afterEach, expect, it } from "vitest";
import { previewDiffs } from "./diffs.ts";
import { policyFor } from "./exec/policy.ts";
import { exactFileTool, existingFileSpelling, fileDenial, fileOperation, insideWorkspace } from "./file-operations.ts";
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
	expect(needsApproval(call("@../outside"), "workspace-write", cwd, [])).toBe(false);
	for (const path of ["../outside", pathToFileURL(join(root, "outside")).href]) {
		expect(needsApproval(call(path), "workspace-write", cwd, [])).toBe(true);
	}
	const denial = (path: string) => fileDenial(fileOperation(call(path), cwd)!, policy);
	expect(denial(pathToFileURL(join(home, "secret")).href)).toMatch(/protected/);
	expect(denial(".git/hooks/post-checkout")).toMatch(/protected/);
	expect(denial("src/new")).toBeUndefined();
	expect(fileDenial(fileOperation(call("file"), cwd)!, { ...policy, mode: "read-only" })).toMatch(/Read-only/);
});

it.each([
	["@types/global.d.ts", "types/global.d.ts"],
	["会議　メモ.md", "会議 メモ.md"],
])("checks, previews and writes the same literal file %s", async (path, other) => {
	const { cwd } = setup();
	for (const dir of ["@types", "types"]) mkdirSync(join(cwd, dir));
	writeFileSync(join(cwd, other), "other");
	const args = { path, content: "first" };
	const call = { name: "write", arguments: args };
	expect(fileOperation(call, cwd)?.paths).toEqual([join(cwd, path)]);
	expect(previewDiffs(call, cwd)).toEqual([{ path, diff: "+1 first" }]);
	const api = { env: new NodeExecutionEnv({ cwd }) } as never;
	await createWriteTool().execute(args, api, BACKGROUND_CONTEXT);
	expect(existingFileSpelling(cwd, path)).toBe(path);
	await exactFileTool(createEditTool()).execute(
		{ path, edits: [{ oldText: "first", newText: "second" }] },
		api,
		BACKGROUND_CONTEXT,
	);
	expect(readFileSync(join(cwd, path), "utf8")).toBe("second");
	expect(readFileSync(join(cwd, other), "utf8")).toBe("other");
});

it("selects an existing spelling before approval, including file URLs and dangling links", () => {
	const { cwd, policy } = setup();
	const raw = "Capture d'écran　1 AM.png";
	const actual = "Capture d’écran 1 AM.png";
	writeFileSync(join(cwd, actual), "first");
	expect(existingFileSpelling(cwd, raw)).toBe(actual);
	expect(existingFileSpelling(cwd, pathToFileURL(join(cwd, raw)).href)).toBe(join(cwd, actual));
	symlinkSync(join(cwd, "missing"), join(cwd, raw));
	const path = existingFileSpelling(cwd, raw);
	expect(path).toBe(raw);
	expect(fileDenial(fileOperation({ name: "edit", arguments: { path } }, cwd)!, policy)).toMatch(/link/);
});

it("never redirects a read or edit to a sibling if the selected spelling disappears", async () => {
	const { cwd } = setup();
	const path = "one　two";
	writeFileSync(join(cwd, path), "first");
	writeFileSync(join(cwd, "one two"), "first");
	expect(existingFileSpelling(cwd, path)).toBe(path);
	rmSync(join(cwd, path));
	const api = { env: new NodeExecutionEnv({ cwd }) } as never;
	for (const tool of [createReadTool(), createEditTool()]) {
		await expect(
			exactFileTool(tool).execute({ path, edits: [{ oldText: "first", newText: "second" }] }, api, BACKGROUND_CONTEXT),
		).rejects.toThrow(/target changed/);
	}
	expect(readFileSync(join(cwd, "one two"), "utf8")).toBe("first");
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
