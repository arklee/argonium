import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { policyFor } from "./exec/policy.ts";
import { fileDenial, fileOperation } from "./file-operations.ts";
import { applyPlan, patchFiles, planPatch } from "./patch.ts";
import { needsApproval } from "./permissions.ts";
import { planModeVerdict } from "./plan-mode.ts";

let cwd: string;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "argonium-patch-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));
const patch = (body: string) => ({ input: `*** Begin Patch\n${body}\n*** End Patch` });
const call = (body: string) => ({ name: "apply_patch", arguments: patch(body) });

it("preflights all updates before touching any file, preserving BOM and line endings", () => {
	const path = join(cwd, "example");
	writeFileSync(path, "\uFEFF1\r\n2\r\n");
	const update = "*** Update File: example\n@@\n 1\n-2\n+3";
	expect(() =>
		applyPlan(planPatch(patch(`*** Add File: new\n+test\n${update.replace("-2", "-missing")}`), cwd)),
	).toThrow();
	expect(existsSync(join(cwd, "new"))).toBe(false);
	applyPlan(planPatch(patch(`${update}\n*** Add File: dir/new\n+file`), cwd));
	expect(readFileSync(path, "utf8")).toBe("\uFEFF1\r\n3\r\n");
	expect(readFileSync(join(cwd, "dir/new"), "utf8")).toBe("file\n");
	applyPlan(planPatch(patch("*** Delete File: dir/new"), cwd));
	expect(existsSync(join(cwd, "dir/new"))).toBe(false);
});

it("moves a file without changing its contents or overwriting an existing destination", () => {
	const path = join(cwd, "start");
	writeFileSync(path, "unchanged");
	const move = patch("*** Update File: start\n*** Move to: finish");
	applyPlan(planPatch(move, cwd));
	expect(existsSync(path)).toBe(false);
	expect(readFileSync(join(cwd, "finish"), "utf8")).toBe("unchanged");
	writeFileSync(path, "another");
	expect(() => planPatch(move, cwd)).toThrow(/exists/);
});

it("checks both endpoints of moves even if another file is in scope", () => {
	const body = "*** Add File: here\n+ok\n*** Update File: a\n*** Move to: ../outside/key\n@@\n-a\n+b";
	const op = fileOperation(call(body), cwd)!;
	expect(op.paths).toEqual(["here", "a", "../outside/key"].map((name) => join(cwd, name)));
	expect(patchFiles(patch(body))[1]).toEqual({ op: "move", path: "a", movePath: "../outside/key" });
	expect(needsApproval(call(body), "workspace-write", cwd, [])).toBe(true);
	expect(fileDenial(op, policyFor({ mode: "workspace-write", cwd, home: join(cwd, "../outside") }))).toMatch(
		/protected/,
	);
	expect(fileDenial(op, policyFor({ mode: "read-only", cwd, home: cwd }))).toMatch(/Read-only/);
});

it("limits plan mode to a single add or update of the plan", () => {
	const check = (body: string) => planModeVerdict(call(body), cwd, join(cwd, "plan"));
	expect(check("*** Add File: plan\n+ok")).toBe("plan-file");
	expect(check("*** Update File: plan\n@@\n-old\n+new")).toBe("plan-file");
	for (const body of [
		"*** Delete File: plan",
		"*** Add File: plan\n+ok\n*** Add File: other\n+bad",
		"*** Update File: plan\n*** Move to: other\n@@\n-a\n+b",
	])
		expect(check(body)).toMatch(/only the plan/);
});

it("rejects malformed patches, ambiguous duplicate paths and overwrites", () => {
	writeFileSync(join(cwd, "file"), "before");
	for (const body of ["", "invalid", "*** Add File: file\n+bad", "*** Add File: new\n+1\n*** Add File: ./new\n+2"])
		expect(() => planPatch(patch(body), cwd)).toThrow();
});

it.each([
	"*** Add File: a\n+one\n*** Add File: a/b\n+two",
	"*** Add File: a/b\n+two\n*** Add File: a\n+one",
	"*** Update File: source\n*** Move to: a/b\n*** Add File: a\n+one",
])("rejects file/directory conflicts before applying earlier hunks (%s)", (body) => {
	writeFileSync(join(cwd, "source"), "original");
	expect(() => applyPlan(planPatch(patch(`*** Add File: earlier\n+ok\n${body}`), cwd))).toThrow();
	expect(existsSync(join(cwd, "earlier"))).toBe(false);
	expect(existsSync(join(cwd, "a"))).toBe(false);
	expect(readFileSync(join(cwd, "source"), "utf8")).toBe("original");
});
