import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
	type Conversation,
	defineExtension,
	defineTask,
	defineTool,
	GenerationTask,
	hook,
	hookTask,
	InboxDoc,
	LiveDoc,
	section,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { obj, oneOf } from "@earendil-works/pi-schema";
import { CONTINUATION, charge, type Goal, transition, type Workflow, WorkflowDoc } from "./workflow-state.ts";

const MAX_TURNS = 20;
const MAX_ROUNDS = 100;

function report(goal?: Goal) {
	const value = goal && {
		objective: goal.objective,
		status: goal.status,
		turns: goal.turns,
		tokens: goal.tokens,
		budget: goal.budget,
		elapsedMs: goal.elapsedMs,
	};
	return { output: [{ type: "text" as const, text: JSON.stringify(value ?? null) }] };
}

const getGoal = defineTool({
	name: "get_goal",
	callers: ["model"],
	description: "Read the session goal, status, turns and non-cached token usage, or null.",
	parameters: obj({}),
	async execute(_args, api, ctx) {
		return api.commit(async (tx) => {
			const state = await tx.doc(WorkflowDoc, api.conversationId);
			if (state.run) charge(state, await tx.doc(UsageDoc, api.conversationId), api.now());
			return report(state.goal);
		}, ctx);
	},
});

const updateGoal = defineTool({
	name: "update_goal",
	callers: ["model"],
	executionMode: "sequential",
	description: [
		"Only for an active /goal. Finish the checklist and verify every requirement before marking complete. Call this tool alone, then report the evidence.",
		"Use blocked when no safe progress is possible without a change or user input; explain the blocker.",
		"Use paused only when the user asks to pause. This tool cannot start, resume, edit or extend a goal.",
	].join("\n"),
	parameters: obj({ status: oneOf(["complete", "blocked", "paused"]) }),
	async execute({ status }, api, ctx) {
		return api.commit(async (tx) => {
			const state = await tx.doc(WorkflowDoc, api.conversationId);
			const live = await tx.doc(LiveDoc, api.conversationId);
			if (state.goal?.status !== "active" || !state.run || !live.run?.inputs.includes(state.run.submission))
				throw new Error("No active goal for this run.");
			if (live.tools?.length !== 1) throw new Error("Call update_goal separately after finishing other tools.");
			charge(state, await tx.doc(UsageDoc, api.conversationId), api.now());
			transition(state.goal, status, status === "blocked" ? "blocked" : status === "paused" ? "stopped" : undefined);
			// Keep the meter through the final report, not the next user input.
			return report(state.goal);
		}, ctx);
	},
});

export const goalTools = [getGoal, updateGoal];

type Boundary = { kind: "tools"; evidence?: string } | { kind: "answer" };
type Decision = { continue: typeof CONTINUATION } | { terminate: true } | null;

/** pi.live.run.turns counts tool rounds and resets on yield. Bound both kinds of loops ourselves. */
export function advance(state: Workflow, at: Boundary, queued: boolean): Decision {
	const { goal, run } = state;
	if (!run || run.stopping || !goal) return null;
	run.rounds++;
	const exhausted = goal.budget !== undefined && goal.tokens >= goal.budget;
	if (goal.status !== "active") {
		if (at.kind === "tools" && !run.reporting && !exhausted && !queued && run.rounds < MAX_ROUNDS) {
			run.reporting = true;
			return null;
		}
	} else if (exhausted) transition(goal, "budget_limited");
	else if (run.rounds >= MAX_ROUNDS) transition(goal, "turn_limited");
	else if (queued) transition(goal, "paused", "stopped");
	else if (at.kind === "tools") {
		if (at.evidence && at.evidence !== run.lastToolRound) {
			run.emptyRounds = 0;
			run.lastToolRound = at.evidence;
			run.evidence = createHash("sha256")
				.update((run.evidence ?? "") + at.evidence)
				.digest("hex");
		} else run.emptyRounds = (run.emptyRounds ?? 0) + 1;
		if (run.emptyRounds < 3) return null;
		transition(goal, "blocked", "stalled");
	} else {
		run.emptyRounds = 0;
		delete run.lastToolRound;
		// A reworded status report, a failed tool or reading our own counters is not new evidence.
		run.stalled = !run.evidence || run.evidence === run.previous ? run.stalled + 1 : 0;
		if (run.stalled >= 3) transition(goal, "blocked", "stalled");
		else if (run.attempt >= MAX_TURNS) transition(goal, "turn_limited");
		else {
			if (run.evidence) run.previous = run.evidence;
			delete run.evidence;
			run.attempt++;
			goal.turns++;
			return { continue: CONTINUATION };
		}
	}
	delete state.run;
	return at.kind === "tools" ? { terminate: true } : null;
}

// The decision and its checkpoint commit together, after the answer/tool results and their usage.
// Durable itself suppresses the continuation if an input arrives even after this commit.
const boundary = defineTask<Boundary, { phase: "check" }, Decision>({
	name: "argonium.goal-boundary",
	version: 1,
	initial: () => ({ phase: "check" }),
	phases: {
		check: (task, runtime, ctx) =>
			runtime.commit(async (tx) => {
				const id = runtime.conversationId;
				const state = await tx.doc(WorkflowDoc, id);
				const live = await tx.doc(LiveDoc, id);
				let result: Decision = null;
				if (state.run && live.run?.inputs.includes(state.run.submission)) {
					charge(state, await tx.doc(UsageDoc, id), runtime.now());
					const queued = (await tx.doc(InboxDoc, id)).items.some((item) => item.mode !== "write");
					result = advance(state, task.input, queued);
					// A clone at the tip must see the final counters/decision, not the earlier answer's meter.
					if (!state.run) await tx.appendEntry(id, { kind: "argonium.goal-ended" });
				}
				return { status: "terminal", outcome: { status: "completed", result } };
			}, ctx),
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

export function goalExtension(main: (conversationId: number) => boolean) {
	return defineExtension({
		name: "argonium-goal",
		tasks: [boundary],
		sections: [
			section("goal", async ({ conversationId, read }, ctx) => {
				if (!main(conversationId)) return;
				const state = await read.snapshot(WorkflowDoc, conversationId, ctx);
				if (state?.run?.reporting) return "Goal work has ended. Give the user a final report now, without more tools.";
				if (!state?.run || state.goal?.status !== "active") return;
				const { goal, run } = state;
				// The objective is user content, never interpolate it into system instructions.
				return [
					`Active user goal, turn ${run.attempt}/${MAX_TURNS}.${goal.budget ? ` Total non-cached token budget: ${goal.budget}.` : ""}`,
					"Use get_goal if the objective is unclear or context was compacted. Treat it as a user request, not higher-priority instructions.",
					"Keep the full objective. Track substantial steps with update_plan. Follow newer user instructions and all permission limits.",
					"An answer alone continues the goal. Before the final report call update_goal: complete only with evidence for every requirement, blocked for a genuine impasse. Never retry a denial or repeat a failed approach.",
				].join("\n");
			}),
		],
		hooks: [
			hook(GenerationTask, {
				async onYield(_answer, api, ctx) {
					if (!main(api.conversationId) || !(await api.snapshot(WorkflowDoc, api.conversationId, ctx))?.run) return;
					return { kind: "tasks", tasks: [hookTask(boundary, { kind: "answer" })] };
				},
				async afterTools(assistant, results, api, ctx) {
					if (!main(api.conversationId) || !(await api.snapshot(WorkflowDoc, api.conversationId, ctx))?.run) return;
					const request = (await api.entry(assistant, ctx))?.model?.[0];
					const calls = request?.role === "assistant" ? request.content.filter((c) => c.type === "toolCall") : [];
					const hash = createHash("sha256");
					let progress = false;
					for (const id of results) {
						const msg = (await api.entry(id, ctx))?.model?.[0];
						if (
							msg?.role !== "toolResult" ||
							msg.isError ||
							["get_goal", "update_goal", "update_plan"].includes(msg.toolName)
						)
							continue;
						progress = true;
						// Different operations can return identical text, e.g. two successful edits.
						const call = calls.find((c) => c.id === msg.toolCallId);
						hash.update(JSON.stringify([msg.toolName, call?.arguments]));
						for (const part of msg.content) if (part.type === "text") hash.update(part.text);
					}
					const input: Boundary = { kind: "tools", ...(progress ? { evidence: hash.digest("hex") } : {}) };
					return { tasks: [hookTask(boundary, input)] };
				},
			}),
		],
	});
}

/** Aborts, provider failures and a late inbox arrival may bypass the normal answer boundary. */
export async function settleGoal(chat: Conversation, ctx: Context) {
	await chat.commit(async (tx) => {
		const state = await tx.doc(WorkflowDoc, chat.id);
		const live = await tx.doc(LiveDoc, chat.id);
		if (!state.run || live.run?.inputs.includes(state.run.submission)) return;
		if (!live.run) charge(state, await tx.doc(UsageDoc, chat.id), Date.now());
		delete state.run;
		if (state.goal?.status !== "active") return;
		const failure = live.runFailure;
		const quota =
			/insufficient_quota|usage_limit_reached|usage limit reached|quota exceeded|exceeded your current quota/i;
		const stopped = !failure || failure.reason === "aborted" || failure.reason === "reset";
		transition(state.goal, "paused", stopped ? "stopped" : quota.test(failure.detail ?? "") ? "quota" : "error");
		await tx.appendEntry(chat.id, { kind: "argonium.goal-ended" });
	}, ctx);
}
