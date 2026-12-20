import { randomUUID } from "node:crypto";
import type { GoalState } from "@argonium/shared";
import type { Context } from "@earendil-works/chord/context";
import {
	defineDoc,
	LiveDoc,
	type SubmissionId,
	type ToolExecutionApi,
	type UsageState,
} from "@earendil-works/pi-durable";
import type { TodoState } from "./todo.ts";

export const GOAL = "builtin:goal";
export const TODO = "builtin:todo";
export const WORKFLOW = "argonium.workflow";
// onYield writes a pi.user entry. Use a distinct two-block input, not a text prefix a person could type.
export const CONTINUATION = [
	{ type: "text" as const, text: "[Argonium: automatic goal continuation]" },
	{ type: "text" as const, text: "Continue the active goal. Verify progress or report a genuine blocker." },
];

export type Goal = { [K in keyof GoalState]: GoalState[K] } & { actionRevision: string };
export type GoalWork = { kind: "agent"; id: string; round: number } | { kind: "job"; id: string };
export type Workflow = {
	goal?: Goal;
	todo?: TodoState;
	/** One explicit start/resume. Only this input's run may spend or continue this goal. */
	run?: {
		submission: SubmissionId;
		meter: number;
		since: number;
		attempt: number;
		rounds: number;
		stalled: number;
		emptyRounds?: number;
		lastToolRound?: string;
		reporting?: boolean;
		stopping?: boolean;
		evidence?: string;
		previous?: string;
		background?: GoalWork[];
		/** Receipts for the next main request, not proof that a stopped run read a report. */
		received?: GoalWork[];
	};
};

export const WorkflowDoc = defineDoc<Workflow>({
	kind: WORKFLOW,
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({}),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

/** Only a launch inside this metered submission may delay its answer. Never adopt a session's other work. */
export async function trackGoalWork(
	api: Pick<ToolExecutionApi, "conversationId" | "commit">,
	work: GoalWork,
	ctx: Context,
) {
	return api.commit(async (tx) => {
		const state = await tx.doc(WorkflowDoc, api.conversationId);
		const run = state.run;
		if (!run || run.stopping || state.goal?.status !== "active") return;
		if (!(await tx.doc(LiveDoc, api.conversationId)).run?.inputs.includes(run.submission)) return;
		const others = run.background?.filter((other) => other.kind !== work.kind || other.id !== work.id) ?? [];
		run.background = [...others, work];
	}, ctx);
}

export function spent(usage: UsageState) {
	return Object.values(usage.models).reduce((sum, u) => sum + u.input + u.cacheWrite + u.output, 0);
}

/** Charge committed responses, not hook invocations, retries in flight or cached reads. */
export function charge({ goal, run }: Workflow, ledger: UsageState, now: number) {
	if (!goal || !run) return;
	const total = spent(ledger);
	goal.tokens += Math.max(0, total - run.meter);
	goal.elapsedMs = (goal.elapsedMs ?? 0) + Math.max(0, now - run.since);
	run.meter = total;
	run.since = now;
}

export function transition(goal: Goal, status: Goal["status"], reason?: Goal["stopReason"]) {
	goal.status = status;
	goal.actionRevision = randomUUID();
	if (reason) goal.stopReason = reason;
	else delete goal.stopReason;
}

/** A fork inherits progress at its cut, never permission to run or actions from the original UI. */
export function restoreWorkflow(state: Workflow) {
	delete state.run;
	if (state.goal?.status === "active") transition(state.goal, "paused", "restored");
	else if (state.goal) state.goal.actionRevision = randomUUID();
	if (state.todo) state.todo.actionRevision = randomUUID();
}
