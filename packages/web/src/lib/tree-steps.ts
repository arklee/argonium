import type { SessionTreeStep, SessionTreeStepSummary } from "@argonium/shared";

/** A tool call paired with the step that answered it (if that step is in the same node). */
export interface PairedToolCall<S extends SessionTreeStepSummary = SessionTreeStep> {
	call: NonNullable<S["toolCalls"]>[number];
	/** The `llm_call` step that issued the call. */
	llmStep: S;
	result?: S;
}

export type TurnTimelineItem<S extends SessionTreeStepSummary = SessionTreeStep> =
	| { type: "step"; step: S }
	| { type: "llm"; step: S; calls: PairedToolCall<S>[] };

/**
 * Group a node's raw steps into a timeline where each LLM call carries its tool calls and their results.
 * Tool results whose call is not in this node (or old sessions without call ids) stay as standalone steps.
 */
export function buildTurnTimeline<S extends SessionTreeStepSummary>(steps: readonly S[]): TurnTimelineItem<S>[];
export function buildTurnTimeline(
	steps: readonly SessionTreeStepSummary[],
): TurnTimelineItem<SessionTreeStepSummary>[] {
	const resultsByCallId = new Map<string, SessionTreeStepSummary>();
	for (const step of steps) {
		if (step.kind === "tool_result" && step.toolCallId) resultsByCallId.set(step.toolCallId, step);
	}
	const paired = new Set<string>();
	const items: TurnTimelineItem<SessionTreeStepSummary>[] = [];
	for (const step of steps) {
		if (step.kind === "llm_call") {
			const calls = (step.toolCalls ?? []).map((call): PairedToolCall<SessionTreeStepSummary> => {
				const result = resultsByCallId.get(call.id);
				if (result) paired.add(result.entryId);
				return result ? { call, llmStep: step, result } : { call, llmStep: step };
			});
			items.push({ type: "llm", step, calls });
		} else if (step.kind !== "tool_result" || !paired.has(step.entryId)) {
			items.push({ type: "step", step });
		}
	}
	return items;
}

/** Find a tool call in a node by call id, or by the entry id of its result step. */
export function findToolCall(
	steps: readonly SessionTreeStep[],
	ref: { toolCallId?: string; resultEntryId?: string },
): PairedToolCall | undefined {
	let callId = ref.toolCallId;
	if (!callId && ref.resultEntryId) {
		callId = steps.find((s) => s.entryId === ref.resultEntryId && s.kind === "tool_result")?.toolCallId;
	}
	if (!callId) return undefined;
	for (const step of steps) {
		if (step.kind !== "llm_call") continue;
		const call = step.toolCalls?.find((c) => c.id === callId);
		if (!call) continue;
		const result = steps.find((s) => s.kind === "tool_result" && s.toolCallId === callId);
		return result ? { call, llmStep: step, result } : { call, llmStep: step };
	}
	return undefined;
}

/** One-line summary of tool arguments: the first string-ish value, else compact JSON. */
export function summarizeToolArgs(argsJson: string, max = 120): string {
	let text = argsJson;
	try {
		const parsed = JSON.parse(argsJson) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const values = Object.values(parsed as Record<string, unknown>);
			const first = values.find((v) => typeof v === "string" && v.trim()) as string | undefined;
			text = first ?? JSON.stringify(parsed);
			if (text === "{}") return "";
		} else {
			text = JSON.stringify(parsed);
		}
	} catch {
		// Truncated or invalid JSON: show it raw.
	}
	const clean = text.replace(/\s+/g, " ").trim();
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** One request of a turn as the inspector lists it: when the model ran and when its tools ran. */
export interface RequestTiming {
	/** Request start, model end; absent without a duration. */
	start?: number;
	modelEnd?: number;
	/** First tool start to last tool end, over the tools that report a duration. */
	toolStart?: number;
	toolEnd?: number;
}

/**
 * Times a request from its step (stamped when the message ended, `durationMs` back to its start) and its tool
 * results (stamped when each ended, `durationMs` back to its start). Tools that ran in parallel overlap.
 */
export function requestTiming(item: Extract<TurnTimelineItem<SessionTreeStepSummary>, { type: "llm" }>): RequestTiming {
	const timing: RequestTiming = {};
	const { step } = item;
	if (step.durationMs !== undefined && step.timestamp > 0) {
		timing.start = step.timestamp - step.durationMs;
		timing.modelEnd = step.timestamp;
	}
	for (const { result } of item.calls) {
		if (!result || result.durationMs === undefined || !(result.timestamp > 0)) continue;
		const start = result.timestamp - result.durationMs;
		timing.toolStart = Math.min(timing.toolStart ?? start, start);
		timing.toolEnd = Math.max(timing.toolEnd ?? result.timestamp, result.timestamp);
	}
	return timing;
}

/** The time a turn's requests cover, from the first start to the last end. */
export function timingSpan(timings: readonly RequestTiming[]): { start: number; end: number } | undefined {
	let start = Number.POSITIVE_INFINITY;
	let end = Number.NEGATIVE_INFINITY;
	for (const t of timings) {
		for (const v of [t.start, t.toolStart]) if (v !== undefined) start = Math.min(start, v);
		for (const v of [t.modelEnd, t.toolEnd]) if (v !== undefined) end = Math.max(end, v);
	}
	return end > start ? { start, end } : undefined;
}
