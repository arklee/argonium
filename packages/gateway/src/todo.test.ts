import { compile } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { RequestError } from "./server.ts";
import { clearTodo, editTasks, type TodoState, taskChanges, todoTool } from "./todo.ts";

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
	const state: { todo?: TodoState } = { todo: { actionRevision: "current", items: [{ ...active }] } };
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

it("batches transitions, preserving identities, order and descriptions across edits", () => {
	const initial: TodoState = {
		items: [
			{ ...active, id: "a" },
			{ id: "b", step: "Publish", status: "pending" },
		],
		actionRevision: "r",
		callId: "tool",
	};
	const updated = editTasks(initial, "r", [
		{ id: "b", status: "in_progress", description: "  on staging ", move: "up" },
		{ id: "a", status: "completed" },
		{ step: " Follow up " },
	]);
	expect(updated).toMatchObject({
		userEdited: true,
		callId: "tool",
		items: [
			{ id: "b", description: "on staging", status: "in_progress" },
			{ id: "a", status: "completed" },
			{ id: expect.any(String), step: "Follow up", status: "pending" },
		],
	});
	expect(initial.items[0]).toMatchObject(active);
	expect(() => editTasks(updated, "r", [{ id: "b", remove: true }])).toThrow(/changed/);
	const next = editTasks(
		updated,
		updated.actionRevision,
		[
			{ id: "b", description: "" },
			{ id: "a", remove: true },
		],
		"tool2",
	);
	expect(next.items[0]?.description).toBeUndefined();
	expect(next.items[1]?.id).toBe(updated.items[2]?.id);
	expect(next.callId).toBe("tool2");
});

it("rejects invalid batches atomically and validates UI input separately from model calls", () => {
	for (const value of [
		[],
		null,
		[{ step: " " }],
		[{ step: "x", extra: true }],
		[{ status: "unknown" }],
		[{ description: "x".repeat(2001) }],
	])
		expect(() => taskChanges(value)).toThrow(RequestError);
	const list: TodoState = { items: [{ ...active, id: "a" }], actionRevision: "r" };
	for (const batch of [
		[
			{ id: "a", step: "changed" },
			{ id: "missing", remove: true },
		],
		[{ id: "a", remove: true, step: "ambiguous" }],
		[{ id: "a", move: "up" }],
		[active],
		Array(50).fill({ step: "extra" }),
	])
		expect(() => editTasks(list, "r", taskChanges(batch))).toThrow(RequestError);
	expect(list.items).toEqual([{ ...active, id: "a" }]);
});
