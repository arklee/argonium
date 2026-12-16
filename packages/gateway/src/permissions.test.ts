import { expect, test } from "vitest";
import { commandParts, needsApproval, suggestRule } from "./permissions.ts";

const bash = (command: string) => ({ name: "bash", arguments: { command } });
const asks = (command: string, rules: { tool: string; command?: string }[] = []) =>
	needsApproval(bash(command), "workspace-write", "/work", rules);

test("splits a command line into simple commands, or gives up", () => {
	expect(commandParts("ls -la && git status | head -5; pwd")).toEqual([
		["ls", "-la"],
		["git", "status"],
		["head", "-5"],
		["pwd"],
	]);
	expect(commandParts(`grep "a b" 'c;d' 2>/dev/null`)).toEqual([["grep", "a b", "c;d"]]);
	for (const command of [
		"echo $(id)",
		"cat a > b",
		"ls `pwd`",
		"if true; then ls; fi",
		"a &",
		"FOO=1 ls",
		"(ls)",
		'echo "$(id)"',
		"ls ;; pwd",
	])
		expect(commandParts(command), command).toBeUndefined();
});

test("commands that only read run without asking", () => {
	for (const command of [
		"pwd; ls -la",
		"cat a.txt | head -3",
		"git status --short && git diff",
		"find . -name '*.ts'",
		"rg TODO src",
		"git branch --show-current",
		"cd src && ls",
	])
		expect(asks(command), command).toBe(false);
	for (const command of [
		"rm a.txt",
		"ls; rm a.txt",
		"find . -delete",
		"git commit -m x",
		"git branch -D main",
		"git -C /x status",
		"cat a > b",
		"npm test",
		"sort -o out in",
		"rg --pre sh x",
		"ls $(rm a)",
		"git stash",
	])
		expect(asks(command), command).toBe(true);
});

test("a rule covers one part at a time", () => {
	const rules = [{ tool: "bash", command: "npm test" }];
	expect(asks("npm test -- --watch", rules)).toBe(false);
	expect(asks("git status && npm test", rules)).toBe(false);
	expect(asks("npm test; rm -rf x", rules)).toBe(true);
	expect(asks("npm testing", rules)).toBe(true);
	expect(asks("rm x", [{ tool: "bash" }])).toBe(false);
});

test("files inside the directory are written without asking, others ask", () => {
	const write = (path: string) => needsApproval({ name: "write", arguments: { path } }, "workspace-write", "/work", []);
	expect(write("src/a.ts")).toBe(false);
	expect(write("../a.ts")).toBe(true);
	expect(needsApproval({ name: "write", arguments: { path: "a" } }, "read-only", "/work", [])).toBe(true);
	expect(needsApproval(bash("ls"), "read-only", "/work", [])).toBe(false);
	expect(needsApproval(bash("rm -rf /"), "full-access", "/work", [])).toBe(false);
});

test("suggests the first part that needs a rule, or nothing", () => {
	expect(suggestRule(bash("npm run build -- --prod"))).toEqual({ tool: "bash", command: "npm run" });
	expect(suggestRule(bash("ls && node test.js"))).toEqual({ tool: "bash", command: "node" });
	expect(suggestRule(bash("echo $(id)"))).toBeUndefined();
	expect(suggestRule({ name: "write", arguments: { path: "a" } })).toEqual({ tool: "write" });
});
