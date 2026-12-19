import { compile } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { RequestError } from "./server.ts";
import { clearTodo, type TodoState, todoTool } from "./todo.ts";

const active = { step: "Check results", status: "in_progress" } as const;

it("requires a bounded, nonblank checklist with known fields and statuses", () => {
	const schema = compile(todoTool.parameters);
	expect(schema.check({ plan: [active] })).toBe(true);
	for (const args of [
		{ plan: [] },
		{ plan: Array(51).fill(active) },
		{ plan: [{ ...active, step: " \n " }] },
		{ plan: [{ ...active, step: "a".repeat(1001) }] },
		{ plan: [{ ...active, status: "done" }] },
		{ plan: [{ ...active, extra: true }] },
		{ plan: [active], explanation: "\t" },
		{ plan: [active], explanation: "a".repeat(2001) },
		{ plan: [active], extra: true },
	])
		expect(schema.check(args)).toBe(false);
});

it("rejects multiple active steps before committing", async () => {
	await expect(todoTool.execute({ plan: [active, active] }, {} as never, {} as never)).rejects.toThrow(/at most one/i);
});

it("clears only a matching, completed revision", () => {
	const state: { todo?: TodoState } = { todo: { actionRevision: "current", items: [active] } };
	expect(() => clearTodo(state, "current")).toThrow(RequestError);
	state.todo!.items[0]!.status = "completed";
	for (const revision of [undefined, "stale"]) {
		expect(() => clearTodo(state, revision)).toThrow(RequestError);
		expect(state.todo).toBeDefined();
	}
	clearTodo(state, "current");
	expect(state).toEqual({});
	expect(() => clearTodo(state, "current")).toThrow(RequestError);
});
