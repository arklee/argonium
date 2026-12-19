import { defineTool } from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { RequestError } from "./server.ts";
import { WorkflowDoc } from "./workflow-state.ts";

const parameters = obj({
	explanation: opt(str({ minLength: 1, maxLength: 2000, pattern: "\\S" })),
	plan: arr(
		obj({
			step: str({ minLength: 1, maxLength: 1000, pattern: "\\S" }),
			status: oneOf(["pending", "in_progress", "completed"]),
		}),
		{ minItems: 1, maxItems: 50 },
	),
});

export type TodoState = {
	items: Static<typeof parameters>["plan"];
	explanation?: string;
	actionRevision: string;
};

export const todoTool = defineTool({
	name: "update_plan",
	callers: ["model"],
	executionMode: "sequential",
	description: [
		"Track progress on substantial multi-step tasks in a checklist visible to the user. Skip simple tasks.",
		"Send the entire plan on every update, optionally explaining changes. Mark steps completed as you finish them.",
		"Use pending, in_progress, or completed for each step. At most one step may be in_progress at a time.",
	].join("\n"),
	parameters,
	async execute({ plan, explanation }, api, ctx) {
		if (plan.filter((item) => item.status === "in_progress").length > 1)
			throw new Error("At most one step can be in_progress at a time.");
		const todo: TodoState = {
			items: plan.map(({ step, status }) => ({ step: step.trim(), status })),
			...(explanation !== undefined ? { explanation: explanation.trim() } : {}),
			actionRevision: crypto.randomUUID(),
		};
		await api.commit(async (tx) => {
			(await tx.doc(WorkflowDoc, api.conversationId)).todo = todo;
		}, ctx);
		const done = plan.filter((item) => item.status === "completed").length;
		return { output: [{ type: "text" as const, text: `Plan updated (${done}/${plan.length} completed).` }] };
	},
});

export function clearTodo(state: { todo?: TodoState }, expectedRevision: unknown) {
	const { todo } = state;
	if (!todo || typeof expectedRevision !== "string" || todo.actionRevision !== expectedRevision)
		throw new RequestError("conflict", "The checklist changed. Review the latest version.");
	if (!todo.items.length || todo.items.some((item) => item.status !== "completed"))
		throw new RequestError("conflict", "Only a completed checklist can be cleared.");
	delete state.todo;
}
