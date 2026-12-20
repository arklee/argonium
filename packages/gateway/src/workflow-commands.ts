import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	type Conversation,
	type EntryDraft,
	InboxDoc,
	LiveDoc,
	type TaskId,
	type Tx,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { USER_ENTRY } from "./project.ts";
import { RequestError } from "./server.ts";
import { clearTodo, editTasks, snapshot, type TaskChanges, taskChanges } from "./todo.ts";
import { charge, GOAL, spent, TODO, transition, WorkflowDoc } from "./workflow-state.ts";

/** Freeze the list at actual delivery. The origin call may be outside a replayed history page. */
export async function carryTasks(tx: Tx, conversationId: Conversation["id"], task: TaskId) {
	const { run } = await tx.doc(LiveDoc, conversationId);
	if (!run || run.taskId !== task || run.inputs.length < 2) return;
	const { todo } = await tx.doc(WorkflowDoc, conversationId);
	if (!todo?.callId || todo.runId !== String(run.inputs[0])) return;
	const input = await tx.submission(run.inputs.at(-1)!);
	if (input?.type !== "input" || input.status !== "placed") return;
	const user = await tx.entry(input.entry);
	if (user?.kind !== USER_ENTRY && user?.kind !== "pi.user") return;
	// Retries, wakeups and recovery may ask again with the same placed input.
	let cursor: Parameters<Tx["scanEntries"]>[2];
	do {
		const tail = await tx.scanEntries({ conversationId, minEntryId: input.entry }, 16, cursor);
		if (tail.items.some((e) => e.kind === "argonium.task-carry" || e.kind === "pi.assistant")) return;
		cursor = tail.next;
	} while (cursor);
	await tx.appendEntry(conversationId, {
		kind: "argonium.task-carry",
		data: { user: String(input.entry), callId: todo.callId, snapshot: snapshot(todo) },
	});
}

export const GOAL_USAGE =
	"/goal [--tokens N] <objective> | status | pause | resume [--tokens N] | edit <objective> | complete | clear";
export type Action =
	| { method: "start"; objective: string; budget?: number }
	| { method: "resume"; budget?: number }
	| { method: "edit"; objective: string }
	| { method: "editTodo"; changes: TaskChanges }
	| { method: "pause" | "complete" | "clear" | "clearTodo" };

function objective(value: unknown) {
	if (typeof value !== "string" || !value.trim() || value.length > 16_000)
		throw new RequestError("bad_request", `Expected an objective of 1–16000 characters. ${GOAL_USAGE}`);
	return value.trim();
}

function budget(value: unknown) {
	if (value === undefined) return;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
		throw new RequestError("bad_request", `Invalid total token budget. ${GOAL_USAGE}`);
	return value;
}

export function goalCommand(text: string): Action | { method: "status" } | undefined {
	if (!/^\/goal(?:\s|$)/.test(text)) return;
	const input = text.slice(5).trim();
	if (!input || input === "status") return { method: "status" };
	if (/^--\s/.test(input)) return { method: "start", objective: objective(input.slice(2)) };
	if (input === "pause" || input === "complete" || input === "clear") return { method: input };
	if (/^edit(?:\s|$)/.test(input)) return { method: "edit", objective: objective(input.slice(4)) };
	const resume = /^resume(?:\s|$)/.test(input);
	const args = resume ? input.slice(6).trim() : input;
	const match = /^--tokens\s+(\d+)([km]?)(?:\s+|$)/i.exec(args);
	const limit = match ? budget(Number(match[1]) * ({ k: 1000, m: 1000000 }[match[2]!.toLowerCase()] ?? 1)) : undefined;
	const rest = args.slice(match?.[0].length ?? 0);
	if (rest.startsWith("--") || (resume && rest)) throw new RequestError("bad_request", GOAL_USAGE);
	return resume ? { method: "resume", budget: limit } : { method: "start", objective: objective(rest), budget: limit };
}

/** This is a closed set of built-in actions, not an extension loader or a generic tool endpoint. */
export function extensionAction(namespace: string, method: string, params: unknown) {
	if (!params || typeof params !== "object" || Array.isArray(params))
		throw new RequestError("bad_request", "Expected action parameters.");
	const args = params as Record<string, unknown>;
	if (typeof args.expectedRevision !== "string") throw new RequestError("bad_request", "Missing action revision.");
	let action: Action;
	if (namespace === TODO && method === "clear") action = { method: "clearTodo" };
	else if (namespace === TODO && method === "edit") action = { method: "editTodo", changes: taskChanges(args.changes) };
	else if (namespace === GOAL && method === "resume") action = { method, budget: budget(args.budget) };
	else if (namespace === GOAL && method === "edit") action = { method, objective: objective(args.objective) };
	else if (namespace === GOAL && (method === "pause" || method === "complete" || method === "clear"))
		action = { method };
	else throw new RequestError("not_found", "Unknown extension action.");
	return { action, revision: args.expectedRevision };
}

export interface WorkflowCommand {
	action: Action;
	requestId: string;
	author?: string;
	text?: string;
	revision?: string;
	briefing?: EntryDraft;
}

/** The user's command, its deduplication key and the new goal are committed as a unit. No optimistic loop state. */
export function applyCommand(chat: Conversation, command: WorkflowCommand, planning: boolean) {
	const { action, requestId, author, revision } = command;
	const id = chat.id;
	return chat.commit(async (tx) => {
		if (await tx.submissionByRequest(id, requestId)) return "handled" as const;
		const state = await tx.doc(WorkflowDoc, id);
		const current = state.goal;
		const live = await tx.doc(LiveDoc, id);
		if (action.method === "editTodo") {
			const next = editTasks(state.todo, revision, action.changes);
			if (next.items.length) state.todo = next;
			else delete state.todo;
			// The historical card keeps this edit even when a later turn replaces the live list.
			await chat.admit(tx, {
				type: "write",
				requestId,
				entry: {
					kind: "argonium.task-edit",
					data: { ...(next.callId && { callId: next.callId }), todo: snapshot(next) },
				},
			});
			return "handled" as const;
		}
		if (action.method === "clearTodo") clearTodo(state, revision);
		else {
			if (revision !== undefined && current?.actionRevision !== revision)
				throw new RequestError("conflict", "The goal changed. Review it and try again.");
			if (action.method === "start" || action.method === "resume") {
				if (planning) throw new RequestError("conflict", "Leave Plan Mode before starting a goal.");
				if (live.run || (await tx.doc(InboxDoc, id)).items.length)
					throw new RequestError("conflict", "Finish the current run and pending messages first.");
				if (action.method === "start" && current && current.status !== "complete")
					throw new RequestError("conflict", "Use /goal edit or /goal clear before replacing an unfinished goal.");
				if (action.method === "resume" && (!current || current.status === "active"))
					throw new RequestError("conflict", "No paused or completed goal to resume.");
				const goal =
					action.method === "start"
						? { objective: action.objective, turns: 0, tokens: 0, elapsedMs: 0 }
						: { ...current! };
				const limit = action.budget ?? (action.method === "resume" ? current?.budget : undefined);
				if (limit !== undefined && limit <= goal.tokens)
					throw new RequestError(
						"bad_request",
						`Increase the total budget above ${goal.tokens}: /goal resume --tokens N`,
					);
				const submission = await chat.admit(tx, {
					type: "input",
					requestId,
					whenBusy: "reject",
					content: goal.objective,
					entry: {
						kind: USER_ENTRY,
						data: { goalCommand: command.text ?? "/goal resume", ...(author ? { author } : {}) },
					},
				});
				// admit must be the first table write. The run sees both entries only once the commit succeeds.
				if (command.briefing) await tx.appendEntry(id, command.briefing);
				state.goal = {
					...goal,
					...(limit !== undefined ? { budget: limit } : {}),
					status: "active",
					turns: goal.turns + 1,
					actionRevision: randomUUID(),
				};
				delete state.goal.stopReason;
				state.run = {
					submission,
					meter: spent(await tx.doc(UsageDoc, id)),
					since: Date.now(),
					attempt: 1,
					rounds: 0,
					stalled: 0,
				};
				return "started" as const;
			}
			if (!current) throw new RequestError("bad_request", GOAL_USAGE);
			if (live.run && current.status !== "active") throw new RequestError("conflict", "Wait for the reply to finish.");
			if (action.method === "edit" && current.status === "active")
				throw new RequestError("conflict", "Pause the goal before editing it.");
			if (action.method === "pause" && current.status !== "active")
				throw new RequestError("conflict", "No active goal to pause.");
			charge(state, await tx.doc(UsageDoc, id), Date.now());
			if (action.method === "clear") delete state.goal;
			else if (action.method === "complete") transition(current, "complete");
			else if (action.method === "edit") {
				current.objective = action.objective;
				transition(current, "paused");
			} else if (action.method === "pause") transition(current, "paused", "stopped");
		}
		// A display-only entry anchors the mutation for later as-of forks, even when the model is idle.
		await chat.admit(tx, { type: "write", requestId, entry: { kind: "argonium.workflow-action" } });
		if (action.method !== "clearTodo" && state.run) {
			if (live.run?.inputs.includes(state.run.submission)) {
				// Keep the owner until the abort settles, even if the gateway exits between these commits.
				state.run.stopping = true;
				return { stop: state.run.submission };
			}
			delete state.run;
		}
		return "handled" as const;
	}, BACKGROUND_CONTEXT);
}
