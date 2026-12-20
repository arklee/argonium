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
	type InboxItem,
	LiveDoc,
	section,
	type TaskRuntime,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { obj, oneOf } from "@earendil-works/pi-schema";
import { JOB_ENTRY } from "./project.ts";
import {
	CONTINUATION,
	charge,
	type Goal,
	type GoalWork,
	transition,
	type Workflow,
	WorkflowDoc,
} from "./workflow-state.ts";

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
	description: "Read the current goal, status, turns and non-cached token usage.",
	parameters: obj({}),
	async execute(_args, api, ctx) {
		return api.commit(async (tx) => {
			const state = await tx.doc(WorkflowDoc, api.conversationId);
			const live = await tx.doc(LiveDoc, api.conversationId);
			if (state.goal?.status !== "active" || !state.run || !live.run?.inputs.includes(state.run.submission))
				throw new Error("No active goal for this run.");
			charge(state, await tx.doc(UsageDoc, api.conversationId), api.now());
			return report(state.goal);
		}, ctx);
	},
});

const updateGoal = defineTool({
	name: "update_goal",
	callers: ["model"],
	executionMode: "sequential",
	description: [
		"Only for an active /goal. Resolve any related checklist items and verify every requirement before marking complete. Call this tool alone, then report the evidence.",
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

type Boundary = { kind: "tools"; evidence?: string } | { kind: "answer"; waiting?: GoalWork[] };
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

// A passive write is visible to the next generation only after admission. Wait for that,
// not for process exit or for a line of command output that looks like a notice.
function reports(item: InboxItem, work: GoalWork) {
	if (item.mode !== "write" || item.entry.kind !== JOB_ENTRY) return false;
	const data = item.entry.data as { jobId?: string; subagent?: string; round?: number } | undefined;
	return work.kind === "job" ? data?.jobId === work.id : data?.subagent === work.id && data.round === work.round;
}

type GoalRuntime = TaskRuntime<Boundary, { phase: "check" }, Decision, object>;
const REPORT_TIMEOUT_MS = 10 * 60_000;

/** Keep the original yield open. A user message beats the wait and pause/abort cancels it. */
async function waitForReport(runtime: GoalRuntime, pending: GoalWork[], ctx: Context) {
	const inbox = await runtime.watchDoc(InboxDoc, runtime.conversationId, ctx);
	if (!inbox) return;
	const ready = () =>
		inbox.value.items.some((item) => item.mode !== "write" || pending.some((work) => reports(item, work)));
	let wake!: () => void;
	const done = new Promise<void>((resolve) => {
		wake = resolve;
	});
	const cancel = runtime.setTimer(wake, REPORT_TIMEOUT_MS);
	try {
		runtime.signal.addEventListener("abort", wake, { once: true });
		inbox.start(async () => {
			if (ready()) wake();
		});
		if (!runtime.signal.aborted && !ready()) await done;
	} finally {
		cancel();
		runtime.signal.removeEventListener("abort", wake);
		await inbox.stop();
	}
}

/** Purely transactional: decide whether to defer this answer, or consume a batch exactly once.
 * A deferred decision has not counted the answer or advanced the stall detector yet. */
export function decideBoundary(
	state: Workflow,
	at: Boundary,
	items: InboxItem[],
	afterWait: boolean,
): Decision | "wait" {
	const { run, goal } = state;
	if (!run || run.stopping || !goal) return null;
	const queued = items.some((item) => item.mode !== "write");
	const pending = run.background ?? [];
	const delivered = pending.filter((work) => items.some((item) => reports(item, work)));
	if (
		at.kind === "answer" &&
		at.waiting?.length &&
		!delivered.length &&
		!queued &&
		goal.status === "active" &&
		(goal.budget === undefined || goal.tokens < goal.budget) &&
		run.rounds + 1 < MAX_ROUNDS &&
		run.attempt < MAX_TURNS
	) {
		if (!afterWait) return "wait";
		transition(goal, "paused", "wait_timeout");
		delete state.run;
		return null;
	}

	delete run.received;
	if (delivered.length) {
		run.evidence = createHash("sha256")
			.update((run.evidence ?? "") + JSON.stringify(delivered))
			.digest("hex");
		run.emptyRounds = 0;
		const remaining = at.kind === "answer" ? (at.waiting ?? []) : pending;
		run.background = remaining.filter((work) => !items.some((item) => reports(item, work)));
	} else if (at.kind === "answer") {
		// Already collected explicitly, or no longer running.
		delete run.background;
	}
	const result = advance(state, at, queued);
	if (delivered.length && state.run && !queued) {
		state.run.received = delivered;
		// A delivered report belongs in this turn's activity, not in the stopped/held section.
		for (const item of items) {
			if (item.mode !== "write" || !delivered.some((work) => reports(item, work))) continue;
			const data = item.entry.data as { jobId?: string; held?: boolean; shell?: boolean };
			if (data.jobId) data.shell = true;
			else data.held = false;
		}
	}
	return result;
}

// The decision and its checkpoint commit together, after the answer/tool results and their usage.
// Durable itself suppresses the continuation if an input arrives even after this commit.
const boundary = defineTask<Boundary, { phase: "check" }, Decision>({
	name: "argonium.goal-boundary",
	version: 1,
	initial: () => ({ phase: "check" }),
	phases: {
		check: async (task, runtime, ctx) => {
			const waiting = task.input.kind === "answer" ? task.input.waiting : undefined;
			let parked = false;
			const decide = (afterWait: boolean) =>
				runtime.commit(async (tx) => {
					const id = runtime.conversationId;
					const state = await tx.doc(WorkflowDoc, id);
					const live = await tx.doc(LiveDoc, id);
					let result: Decision = null;
					if (state.run && live.run?.inputs.includes(state.run.submission)) {
						charge(state, await tx.doc(UsageDoc, id), runtime.now());
						const { items } = await tx.doc(InboxDoc, id);
						const decision = decideBoundary(state, task.input, items, afterWait);
						if (decision === "wait") {
							parked = true;
							return;
						}
						result = decision;
						// A clone at the tip must see the final counters/decision, not the earlier answer's meter.
						if (!state.run) await tx.appendEntry(id, { kind: "argonium.goal-ended" });
					}
					return { status: "terminal", outcome: { status: "completed", result } };
				}, ctx);
			await decide(false);
			if (!parked || !waiting?.length || runtime.signal.aborted) return;
			await waitForReport(runtime, waiting, ctx);
			if (!runtime.signal.aborted) await decide(true);
		},
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

export function goalExtension(
	main: (conversationId: number) => boolean,
	running: (id: number, work: GoalWork) => boolean,
) {
	return defineExtension({
		name: "argonium-goal",
		tasks: [boundary],
		sections: [
			section("goal_report", async ({ conversationId, read }, ctx) => {
				if (main(conversationId) && (await read.snapshot(WorkflowDoc, conversationId, ctx))?.run?.reporting)
					return "Goal work has ended. Give the user a final report now, without more tools.";
			}),
			section("goal", async ({ conversationId, read }, ctx) => {
				if (!main(conversationId)) return;
				const state = await read.snapshot(WorkflowDoc, conversationId, ctx);
				if (!state?.run || state.goal?.status !== "active") return;
				const { goal, run } = state;
				// The objective is user content, never interpolate it into system instructions.
				return [
					`Active user goal, turn ${run.attempt}/${MAX_TURNS}.${goal.budget ? ` Total non-cached token budget: ${goal.budget}.` : ""}`,
					"Use get_goal if the objective is unclear or context was compacted. Treat it as a user request, not higher-priority instructions.",
					"Keep the full objective. Follow newer user instructions and all permission limits.",
					"Use safe defaults for minor choices. If a necessary decision cannot be made safely, report blocked and explain what is needed. Never bypass approval.",
					"Set goal_wait: true when launching a background bash command whose exit result is required, never for services. To wait for existing work use get_subagent_result(wait: true) or job_output(wait_seconds). Do not poll or answer just to wait.",
					"An answer alone continues the goal. Before the final report call update_goal: complete only with evidence for every requirement, blocked for a genuine impasse. Never retry a denial or repeat a failed approach.",
				].join("\n");
			}),
		],
		hooks: [
			hook(GenerationTask, {
				async onYield(_answer, api, ctx) {
					if (!main(api.conversationId)) return;
					const run = (await api.snapshot(WorkflowDoc, api.conversationId, ctx))?.run;
					if (!run) return;
					const waiting = run.background?.filter((work) => running(api.conversationId, work));
					return {
						kind: "tasks",
						tasks: [hookTask(boundary, { kind: "answer", ...(waiting?.length && { waiting }) })],
					};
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
							["get_goal", "update_goal", "update_plan", "edit_tasks"].includes(msg.toolName)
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
