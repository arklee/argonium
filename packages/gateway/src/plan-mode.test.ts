import { linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InteractionResponse } from "@argonium/shared";
import { afterEach, beforeEach, expect, it } from "vitest";
import { planModeVerdict, readPlan, validatePlanResponse } from "./plan-mode.ts";

let cwd: string, path: string;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "argonium-plan-"));
	path = join(cwd, "plan.md");
});
afterEach(() => rmSync(cwd, { force: true, recursive: true }));

it("allows only this session's plan through the file exception, excluding links", () => {
	const check = (name: string, target = path) => planModeVerdict({ name, arguments: { path: target } }, cwd, path);
	for (const name of ["read", "write", "edit"]) expect(check(name)).toBe("plan-file");
	expect(check("read", "a.txt")).toBeUndefined();
	expect(check("write", "a.txt")).toMatch(/only the plan file/);
	const other = join(cwd, "a.txt");
	writeFileSync(other, "private");
	for (const link of [linkSync, symlinkSync]) {
		link(other, path);
		expect(check("edit")).toMatch(/without links/);
		expect(readPlan(path)).toBeUndefined();
		rmSync(path);
	}
});

it("refuses to escalate even a read-only command during planning", () => {
	const shell = (command: string, unsandboxed = false) =>
		planModeVerdict({ name: "bash", arguments: { command, unsandboxed } }, cwd, path);
	expect(shell("git status")).toBeUndefined();
	expect(shell("git status", true)).toMatch(/sandbox/);
	expect(shell("touch file")).toMatch(/only simple commands/);
});

it("only accepts explicit implementation of the reviewed file and still allows feedback on stale plans", () => {
	const item = { plan: "original", planPath: path };
	writeFileSync(path, "original");
	for (const plan of ["implement", "implement_fresh"] as const)
		expect(validatePlanResponse(item, { plan })).toEqual({ plan });
	expect(() => validatePlanResponse(item, { plan: "bad" } as unknown as InteractionResponse)).toThrow();
	writeFileSync(path, "different");
	expect(() => validatePlanResponse(item, { plan: "implement" })).toThrow(/changed/);
	expect(validatePlanResponse(item, { plan: "revise", feedback: " notes " })).toEqual({
		plan: "revise",
		feedback: "notes",
	});
	expect(validatePlanResponse(item, { cancelled: true })).toEqual({ plan: "revise" });
});
