/**
 * Turns "the session was `previous`, it is now `target`" into protocol events. Clients run the shared reducer over
 * these events, so `eventsBetween` is checked against that same reducer: whenever the events do not reproduce
 * `target` exactly, the caller gets one `reset` instead. A change this file has no event for is therefore slower on
 * the wire, never wrong on screen.
 */

import { applySessionEvent, type SessionEvent, type SessionState, type TranscriptItem } from "@argonium/shared";

export function eventsBetween(
	previous: SessionState,
	target: SessionState,
	/** The run that just ended was stopped; only read when the change ends a run. */
	aborted = false,
): { events: SessionEvent[]; exact: boolean } {
	const events = incremental(previous, target, aborted);
	if (events) {
		let reduced = previous;
		for (const event of events) reduced = applySessionEvent(reduced, event);
		if (canonical(reduced) === canonical(target)) return { events, exact: true };
	}
	return { events: [{ type: "reset", state: target }], exact: false };
}

/** JSON with sorted keys; `undefined` members drop out, as they do on the wire. */
export function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, member) => {
		if (!member || typeof member !== "object" || Array.isArray(member)) return member;
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(member).sort()) sorted[key] = (member as Record<string, unknown>)[key];
		return sorted;
	});
}

function incremental(previous: SessionState, target: SessionState, aborted: boolean): SessionEvent[] | undefined {
	const events: SessionEvent[] = [];
	if (previous.status === "idle" && target.status === "running") events.push({ type: "run_started" });

	// Items only ever get appended or replaced in place; anything else (a reset, a rewound window) needs a snapshot.
	if (target.items.length < previous.items.length) return undefined;
	for (let index = 0; index < target.items.length; index++) {
		const before = previous.items[index];
		const after = target.items[index]!;
		if (!before) events.push({ type: "item_added", item: after });
		else if (before.id !== after.id) return undefined;
		else if (canonical(before) !== canonical(after)) events.push(...itemChange(before, after));
	}

	for (const [id, after] of Object.entries(target.tools)) {
		const before = previous.tools[id];
		if (before && canonical(before) === canonical(after)) continue;
		if (after.status === "running") {
			if (before?.status !== "running")
				events.push({ type: "tool_started", toolCallId: id, name: after.name, args: after.args });
			if (after.output !== undefined && after.output !== (before?.status === "running" ? before.output : undefined)) {
				events.push({ type: "tool_updated", toolCallId: id, output: after.output });
			}
		} else if (after.status === "done" || after.status === "error") {
			events.push({
				type: "tool_ended",
				toolCallId: id,
				isError: after.status === "error",
				output: after.output ?? "",
				imageCount: after.imageCount ?? 0,
				...(after.durationMs === undefined ? {} : { durationMs: after.durationMs }),
				...(after.diffs ? { diffs: after.diffs } : {}),
			});
		}
		// "pending" calls come into being with their assistant item.
	}

	for (const interaction of previous.pendingInteractions) {
		if (!target.pendingInteractions.some((other) => other.id === interaction.id)) {
			events.push({ type: "interaction_resolved", interactionId: interaction.id });
		}
	}
	for (const interaction of target.pendingInteractions) {
		if (!previous.pendingInteractions.some((other) => other.id === interaction.id)) {
			events.push({ type: "interaction_requested", interaction });
		}
	}

	if (canonical(previous.diagnostics) !== canonical(target.diagnostics)) {
		events.push({ type: "diagnostics_changed", diagnostics: target.diagnostics });
	}
	if (canonical(previous.queue) !== canonical(target.queue)) events.push({ type: "queue_updated", ...target.queue });
	if (canonical(previous.model) !== canonical(target.model))
		events.push({ type: "model_changed", model: target.model });
	if (previous.name !== target.name) events.push({ type: "name_changed", name: target.name });
	if (
		previous.thinkingLevel !== target.thinkingLevel ||
		canonical(previous.availableThinkingLevels) !== canonical(target.availableThinkingLevels)
	) {
		events.push({
			type: "thinking_level_changed",
			level: target.thinkingLevel,
			availableLevels: target.availableThinkingLevels,
		});
	}
	if (canonical(previous.userBranches) !== canonical(target.userBranches)) {
		// The reducer has no way to clear the list; a session whose branches went away is sent whole.
		if (!target.userBranches) return undefined;
		events.push({ type: "branches_changed", userBranches: target.userBranches });
	}
	if (canonical(previous.planMode) !== canonical(target.planMode)) {
		if (!target.planMode) return undefined;
		events.push({ type: "plan_mode_changed", planMode: target.planMode });
	}
	if (previous.permissionMode !== target.permissionMode)
		events.push({ type: "permission_mode_changed", mode: target.permissionMode });
	if (canonical(previous.contextUsage) !== canonical(target.contextUsage))
		events.push({ type: "context_usage_changed", usage: target.contextUsage });
	if (previous.compacting !== target.compacting) {
		events.push(target.compacting ? { type: "compaction_started" } : { type: "compaction_ended" });
	}
	if (canonical(previous.retry) !== canonical(target.retry)) {
		events.push(target.retry ? { type: "retry_started", ...target.retry } : { type: "retry_ended" });
	}

	for (const subagent of target.subagents ?? []) {
		const before = previous.subagents?.find((other) => other.id === subagent.id);
		if (canonical(before) !== canonical(subagent)) events.push({ type: "subagent_changed", subagent });
	}

	// Background processes: one event carries the state on the call and, with `command`, lists a running one.
	const commands = new Map(target.processes?.map((process) => [process.id, process.command]));
	const told = new Set<number>();
	for (const [id, tool] of Object.entries(target.tools)) {
		if (!tool.process || canonical(previous.tools[id]?.process) === canonical(tool.process)) continue;
		const command = commands.get(tool.process.id);
		events.push({ type: "exec_process", toolCallId: id, process: tool.process, ...(command ? { command } : {}) });
		told.add(tool.process.id);
	}
	// One started on another branch has no call in this transcript; it is still listed.
	for (const process of target.processes ?? []) {
		if (told.has(process.id) || previous.processes?.some((other) => other.id === process.id)) continue;
		events.push({
			type: "exec_process",
			toolCallId: process.toolCallId,
			process: { id: process.id, startedAt: process.startedAt, output: "", status: "running" },
			command: process.command,
		});
	}
	for (const process of previous.processes ?? []) {
		if (told.has(process.id) || target.processes?.some((other) => other.id === process.id)) continue;
		events.push({
			type: "exec_process",
			toolCallId: process.toolCallId,
			process: { id: process.id, startedAt: process.startedAt, output: "", status: "exited" },
		});
	}

	if (previous.status === "running" && target.status === "idle") {
		events.push({ type: "run_settled", aborted, ...(target.lastRunOutcome ? { outcome: target.lastRunOutcome } : {}) });
	}
	return events;
}

/** Streamed text arrives as deltas; every other change to an item replaces it. */
function itemChange(before: TranscriptItem, after: TranscriptItem): SessionEvent[] {
	const replaced: SessionEvent[] = [{ type: "item_replaced", item: after }];
	if (before.kind !== "assistant" || after.kind !== "assistant" || !before.streaming || !after.streaming)
		return replaced;
	const { blocks: beforeBlocks, ...beforeRest } = before;
	const { blocks: afterBlocks, ...afterRest } = after;
	if (canonical(beforeRest) !== canonical(afterRest) || afterBlocks.length < beforeBlocks.length) return replaced;
	const deltas: SessionEvent[] = [];
	for (let index = 0; index < afterBlocks.length; index++) {
		const old = beforeBlocks[index];
		const now = afterBlocks[index]!;
		if (now.type === "toolCall") {
			if (!old || canonical(old) !== canonical(now)) return replaced;
			continue;
		}
		const oldText = old && old.type === now.type ? old.text : old ? undefined : "";
		if (
			oldText === undefined ||
			!now.text.startsWith(oldText) ||
			canonical({ ...now, text: "" }) !== canonical({ type: now.type, text: "" })
		) {
			return replaced;
		}
		// A block that exists but is still empty needs its (empty) delta too, or the reducer never creates it.
		if (now.text !== oldText || !old) {
			deltas.push({
				type: "assistant_delta",
				itemId: after.id,
				contentIndex: index,
				blockType: now.type,
				delta: now.text.slice(oldText.length),
			});
		}
	}
	return deltas;
}
