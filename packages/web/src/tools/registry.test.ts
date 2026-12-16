import type { ToolCallState } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { childToolsOf, displayFor, viewFor } from "./registry";

it("uses accumulated process output and duration without overwriting the actual tool result", () => {
	const tool: ToolCallState = {
		toolCallId: "cmd",
		name: "exec_command",
		status: "done",
		args: { cmd: "watch" },
		durationMs: 250,
		output: "first",
		process: { id: 42, startedAt: 1, status: "exited", output: "firstlast", durationMs: 1500, exitCode: 0 },
	};
	expect(viewFor(tool, tool).tool).toMatchObject({ durationMs: 1500, output: "firstlast" });
	expect(tool.output).toBe("first");
});

it("never infers a display from the tool name; streams the backend's main argument", () => {
	expect(displayFor("exec_command", undefined, undefined, '{"cmd":"pwd')).toEqual({
		kind: "generic",
		title: "exec_command",
		summary: "pwd",
	});
	const shell = { kind: "shell" as const, title: "exec_command", command: "p", summary: "p", streamArg: "cmd" };
	expect(displayFor("exec_command", undefined, shell, '{"cmd":"pwd\\nls')).toMatchObject({
		kind: "shell",
		command: "pwd\nls",
		summary: "pwd",
	});
	const process = { kind: "process" as const, title: "write_stdin", action: "write" as const, processId: 42 };
	expect(displayFor("write_stdin", { session_id: 42, chars: "y" }, process)).toBe(process);
});

describe("childToolsOf", () => {
	const child = (id: string, parent = "root"): ToolCallState => ({
		toolCallId: `${parent}/${id}`,
		parentToolCallId: parent,
		name: "read",
		args: {},
		status: "done",
	});

	it("indexes a tools snapshot once, keeping numeric order and nesting", () => {
		let scans = 0;
		const tools = new Proxy(
			{ "root/10": child("10"), "root/2": child("2"), "root/2/1": child("1", "root/2") },
			{
				ownKeys(target) {
					scans++;
					return Reflect.ownKeys(target);
				},
			},
		);
		expect(childToolsOf(tools, "root")).toEqual([tools["root/2"], tools["root/10"]]);
		expect(childToolsOf(tools, "root/2")).toEqual([tools["root/2/1"]]);
		expect(childToolsOf(tools, "root/10")).toEqual([]);
		expect(scans).toBe(1);
	});

	it("picks up new and updated calls without changing older snapshots", () => {
		const tools = { "root/1": child("1") };
		const updated = { ...tools["root/1"], status: "error" as const };
		const next = { "root/1": updated, "root/2": child("2") };
		expect(childToolsOf(tools, "root")).toEqual([tools["root/1"]]);
		expect(childToolsOf(next, "root")).toEqual([updated, next["root/2"]]);
		expect(childToolsOf(tools, "root")).toEqual([tools["root/1"]]);
	});
});
