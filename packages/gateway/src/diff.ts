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
		if (wireEqual(reduced, target)) return { events, exact: true };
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

/** Protocol objects are JSON values. Compare the shared parts by identity and ignore omitted object fields.
 * Unlike canonical(), this does not allocate copies of the transcript and tool logs on every delta. */
function wireEqual(a: unknown, b: unknown, except?: string): boolean {
	if (a === b) return true;
	if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
	if (Array.isArray(a)) {
		if (!Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !wireEqual(a[i], b[i])) return false;
		return true;
	}
	if (Array.isArray(b)) return false;
	const left = a as Record<string, unknown>,
		right = b as Record<string, unknown>;
	for (const key in left) {
		if (key === except || !Object.hasOwn(left, key)) continue;
		if (!wireEqual(left[key], Object.hasOwn(right, key) ? right[key] : undefined)) return false;
	}
	for (const key in right)
		if (key !== except && Object.hasOwn(right, key) && right[key] !== undefined && !Object.hasOwn(left, key))
			return false;
	return true;
}

function suffix(
	toolCallId: string,
	before: string | undefined,
	after: string,
	processId?: number,
): SessionEvent | undefined {
	if (!before || before.length >= after.length || !after.startsWith(before)) return;
	return {
		type: "tool_output_delta",
		toolCallId,
		offset: before.length,
		delta: after.slice(before.length),
		...(processId === undefined ? {} : { processId }),
	};
}

function incremental(previous: SessionState, target: SessionState, aborted: boolean): SessionEvent[] | undefined {
	const events: SessionEvent[] = [];
	if (previous.status === "idle" && target.status === "running") events.push({ type: "run_started" });

	// Items only ever get appended or replaced in place; anything else (a reset, a rewound window) needs a snapshot.
	if (target.items.length < previous.items.length) return undefined;
	for (let index = 0; index < target.items.length; index++) {
		const before = previous.items[index];
		const after = target.items[index]!;
		if (before === after) continue;
		if (!before) events.push({ type: "item_added", item: after });
		else if (before.id !== after.id) return undefined;
		else if (!wireEqual(before, after)) events.push(...itemChange(before, after));
	}

	const changedProcesses: string[] = [];
	for (const id in target.tools) {
		if (!Object.hasOwn(target.tools, id)) continue;
		const after = target.tools[id]!;
		const before = previous.tools[id];
		if (before === after) continue;
		// Process updates are emitted below and must not repeat a finished command's result.
		if (after.process && !wireEqual(before?.process, after.process)) changedProcesses.push(id);
		// Running tools only emit starts and output changes. Other field changes
		// still have to pass the full reducer check in eventsBetween.
		if (after.status === "running") {
			if (before?.status !== "running")
				events.push({
					type: "tool_started",
					toolCallId: id,
					name: after.name,
					args: after.args,
					...(after.parentToolCallId ? { parentToolCallId: after.parentToolCallId } : {}),
					...(after.display ? { display: after.display } : {}),
				});
			if (after.output !== undefined && after.output !== (before?.status === "running" ? before.output : undefined)) {
				const append = before?.status === "running" ? suffix(id, before.output, after.output) : undefined;
				events.push(append ?? { type: "tool_updated", toolCallId: id, output: after.output });
			}
		} else if (after.status === "done" || after.status === "error") {
			if (before && wireEqual(before, after, "process")) continue;
			events.push({
				type: "tool_ended",
				toolCallId: id,
				isError: after.status === "error",
				output: after.output ?? "",
				imageCount: after.imageCount ?? 0,
				...(after.durationMs === undefined ? {} : { durationMs: after.durationMs }),
				...(after.diffs ? { diffs: after.diffs } : {}),
				...(after.interactionResult && { interactionResult: after.interactionResult }),
				...(after.todo && { todo: after.todo }),
				...(after.imageModel && { imageModel: after.imageModel }),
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

	if (!wireEqual(previous.diagnostics, target.diagnostics)) {
		events.push({ type: "diagnostics_changed", diagnostics: target.diagnostics });
	}
	if (target.skills && !wireEqual(previous.skills, target.skills))
		events.push({ type: "skills_changed", skills: target.skills });
	if (target.mcp && !wireEqual(previous.mcp, target.mcp)) events.push({ type: "mcp_changed", mcp: target.mcp });
	if (target.projectTrust && !wireEqual(previous.projectTrust, target.projectTrust))
		events.push({ type: "project_trust_changed", trust: target.projectTrust });
	const namespaces = new Set([
		...Object.keys(previous.extensionStates ?? {}),
		...Object.keys(target.extensionStates ?? {}),
	]);
	for (const namespace of namespaces) {
		const state = target.extensionStates?.[namespace];
		if (!wireEqual(previous.extensionStates?.[namespace], state))
			events.push({ type: "extension_state_changed", namespace, state });
	}
	if (!wireEqual(previous.queue, target.queue)) events.push({ type: "queue_updated", ...target.queue });
	if (!wireEqual(previous.model, target.model)) events.push({ type: "model_changed", model: target.model });
	if (previous.name !== target.name) events.push({ type: "name_changed", name: target.name });
	if (
		previous.thinkingLevel !== target.thinkingLevel ||
		!wireEqual(previous.availableThinkingLevels, target.availableThinkingLevels)
	) {
		events.push({
			type: "thinking_level_changed",
			level: target.thinkingLevel,
			availableLevels: target.availableThinkingLevels,
		});
	}
	if (!wireEqual(previous.userBranches, target.userBranches)) {
		// The reducer has no way to clear the list; a session whose branches went away is sent whole.
		if (!target.userBranches) return undefined;
		events.push({ type: "branches_changed", userBranches: target.userBranches });
	}
	if (!wireEqual(previous.planMode, target.planMode)) {
		if (!target.planMode) return undefined;
		events.push({ type: "plan_mode_changed", planMode: target.planMode });
	}
	if (previous.permissionMode !== target.permissionMode)
		events.push({ type: "permission_mode_changed", mode: target.permissionMode });
	if (!wireEqual(previous.contextUsage, target.contextUsage))
		events.push({ type: "context_usage_changed", usage: target.contextUsage });
	if (previous.compacting !== target.compacting) {
		events.push(target.compacting ? { type: "compaction_started" } : { type: "compaction_ended" });
	}
	if (!wireEqual(previous.retry, target.retry)) {
		events.push(target.retry ? { type: "retry_started", ...target.retry } : { type: "retry_ended" });
	}

	if (!wireEqual(previous.jobs, target.jobs)) events.push({ type: "jobs_changed", jobs: target.jobs ?? [] });
	for (const subagent of target.subagents ?? []) {
		const before = previous.subagents?.find((other) => other.id === subagent.id);
		if (!wireEqual(before, subagent)) events.push({ type: "subagent_changed", subagent });
	}

	// Background processes: one event carries the state on the call and, with `command`, lists a running one.
	const commands = new Map(target.processes?.map((process) => [process.id, process.command]));
	const told = new Set<number>();
	for (const id of changedProcesses) {
		const process = target.tools[id]!.process!;
		const command = commands.get(process.id);
		const old = previous.tools[id]?.process;
		const append =
			old?.status === "running" && wireEqual(old, process, "output")
				? suffix(id, old.output, process.output, old.id)
				: undefined;
		events.push(append ?? { type: "exec_process", toolCallId: id, process, ...(command ? { command } : {}) });
		told.add(process.id);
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
	const beforeBlocks = before.blocks;
	const afterBlocks = after.blocks;
	if (afterBlocks.length < beforeBlocks.length || !wireEqual(before, after, "blocks")) return replaced;
	const deltas: SessionEvent[] = [];
	for (let index = 0; index < afterBlocks.length; index++) {
		const old = beforeBlocks[index];
		const now = afterBlocks[index]!;
		if (now.type === "toolCall") {
			if (!old || !wireEqual(old, now)) return replaced;
			continue;
		}
		const oldText = old && old.type === now.type ? old.text : old ? undefined : "";
		if (oldText === undefined || !wireEqual(now, { type: now.type }, "text")) return replaced;
		// A block that exists but is still empty needs its (empty) delta too, or the reducer never creates it.
		if (now.text !== oldText || !old) {
			if (now.text.length < oldText.length || !now.text.startsWith(oldText)) return replaced;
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
