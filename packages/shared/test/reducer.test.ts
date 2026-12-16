import { describe, expect, it } from "vitest";
import type { ProjectTrustInfo, SessionDiagnostic, SessionEvent, SessionState } from "../src/protocol.ts";
import { applySessionEvent, createEmptySessionState } from "../src/reducer.ts";

it("replaces Plan Mode state without mutating the previous snapshot", () => {
	const state = createEmptySessionState({ sessionId: "s", cwd: "/" });
	const planMode = { active: true, planPath: "/plans/s.md" };
	const next = applySessionEvent(state, { type: "plan_mode_changed", planMode });
	expect(state.planMode).toBeUndefined();
	expect(next.planMode).toEqual(planMode);
	expect(next.planMode).not.toBe(planMode);
});

function run(events: SessionEvent[], state?: SessionState): SessionState {
	return events.reduce(applySessionEvent, state ?? createEmptySessionState({ sessionId: "s1", cwd: "/p" }));
}

describe("applySessionEvent", () => {
	it("lists running background processes across branches and drops them when they end", () => {
		const process = { id: 7, startedAt: 1, status: "running", output: "" } as const;
		const started = Object.freeze(
			run([
				{ type: "tool_started", toolCallId: "cmd", name: "exec_command", args: { cmd: "watch" } },
				{ type: "exec_process", toolCallId: "cmd", process, command: "watch" },
				{ type: "exec_process", toolCallId: "elsewhere", process: { ...process, id: 8 }, command: "serve" },
				{ type: "exec_process", toolCallId: "cmd", process: { ...process, output: "more" }, command: "watch" },
			]),
		);
		expect(started.tools.cmd?.process?.output).toBe("more");
		expect(started.processes).toEqual([
			{ id: 7, toolCallId: "cmd", command: "watch", startedAt: 1 },
			{ id: 8, toolCallId: "elsewhere", command: "serve", startedAt: 1 },
		]);
		const ended = applySessionEvent(started, {
			type: "exec_process",
			toolCallId: "elsewhere",
			process: { ...process, id: 8, status: "stopped", durationMs: 5 },
		});
		expect(ended.processes?.map((p) => p.id)).toEqual([7]);
		expect(ended.tools).toBe(started.tools);
		// Old backends send no command and never populate the list.
		expect(run([{ type: "exec_process", toolCallId: "x", process }]).processes).toBeUndefined();
	});

	it.each([
		["exec_command", { cmd: "watch" }],
		["bash", { command: "watch", run_in_background: true }],
	])("attaches the process to the %s call that started it, whatever the tier (decisions D62)", (name, args) => {
		const process = { id: 3, startedAt: 1, status: "exited", output: "done", exitCode: 0 } as const;
		const state = run([
			{ type: "tool_started", toolCallId: "cmd", name, args },
			{ type: "exec_process", toolCallId: "cmd", process },
		]);
		expect(state.tools.cmd?.process).toEqual(process);
	});

	it.each(["set", "insert"] as const)("ignores transient editor text %s events", (op) => {
		const state = Object.freeze(run([]));
		expect(applySessionEvent(state, { type: "editor_text", op, text: "你好\ntext" })).toBe(state);
	});

	it("replays concurrent namespace waits and clears them on resume, end or abort", () => {
		const update = { type: "tool_updated", toolCallId: "vm", output: "partial" } as const;
		const waiting = run([
			{ type: "tool_started", toolCallId: "vm", name: "exec", args: {} },
			{ ...update, waitingNamespaces: ["mcp__one", "mcp__two"] },
		]);
		const restored = JSON.parse(JSON.stringify(waiting)) as SessionState;
		const next = run([{ ...update, waitingNamespaces: ["mcp__two"] }, update], restored);
		expect(restored.tools.vm?.waitingNamespaces).toEqual(["mcp__one", "mcp__two"]);
		expect(next.tools.vm?.waitingNamespaces).toEqual(["mcp__two"]);
		expect(run([{ ...update, waitingNamespaces: [] }], next).tools.vm?.waitingNamespaces).toBeUndefined();
		expect(run([{ type: "run_settled", aborted: true }], next).tools.vm?.waitingNamespaces).toBeUndefined();
		const done = run([{ type: "tool_ended", toolCallId: "vm", isError: false, output: "done", imageCount: 0 }], next);
		expect(done.tools.vm?.waitingNamespaces).toBeUndefined();
		expect(run([{ ...update, waitingNamespaces: ["late"] }], done)).toBe(done);
	});

	it("sets and clears the model pool immutably", () => {
		const initial = run([]);
		Object.freeze(initial);
		const pooled = run([{ type: "model_changed", model: { provider: "p@a", id: "m" }, pool: "p" }], initial);
		Object.freeze(pooled);
		const concrete = run([{ type: "model_changed", model: { provider: "p@b", id: "m" } }], pooled);
		expect(initial.modelPool).toBeUndefined();
		expect(pooled.modelPool).toBe("p");
		expect(pooled.model?.provider).toBe("p@a");
		expect(concrete.modelPool).toBeUndefined();
	});
	it("adds, replaces and removes extension clients immutably", () => {
		const namespace = "__proto__";
		const original = { hash: "first", contributes: [] };
		const replacement = { hash: "second", contributes: [] };
		const before = run([{ type: "extension_client_changed", namespace, client: original }]);
		Object.freeze(before);
		Object.freeze(before.extensionClients);
		const after = run([{ type: "extension_client_changed", namespace, client: replacement }], before);
		const cleared = run([{ type: "extension_client_changed", namespace }], after);
		expect(Object.keys(before.extensionClients ?? {})).toEqual([namespace]);
		expect(before.extensionClients?.[namespace]).toBe(original);
		expect(after.extensionClients?.[namespace]).toBe(replacement);
		expect(cleared.extensionClients).toEqual({});
	});
	it("updates extension state immutably and ignores transient extension events", () => {
		const before = run([{ type: "extension_state_changed", namespace: "one", state: { count: 1 } }]);
		Object.freeze(before.extensionStates);
		const after = run([{ type: "extension_state_changed", namespace: "one", state: { count: 2 } }], before);
		const cleared = run([{ type: "extension_state_changed", namespace: "one" }], after);
		expect(before.extensionStates).toEqual({ one: { count: 1 } });
		expect(after.extensionStates).toEqual({ one: { count: 2 } });
		expect(cleared.extensionStates).toEqual({});
		expect(run([{ type: "extension_event", namespace: "one", name: "changed" }], after)).toBe(after);
	});
	it("replaces loaded extensions without mutating previous state", () => {
		const before = run([{ type: "extensions_loaded", ids: ["builtin:mcp"] }]);
		Object.freeze(before);
		Object.freeze(before.loadedExtensions);
		const after = run([{ type: "extensions_loaded", ids: ["builtin:subagent"], builtinSubagentTools: true }], before);
		expect(after.builtinSubagentTools).toBe(true);
		const takeover = run(
			[
				{
					type: "extensions_loaded",
					ids: ["builtin:subagent"],
					builtinSubagentTools: false,
					yieldedBuiltins: ["builtin:subagent"],
				},
			],
			after,
		);
		expect(takeover.builtinSubagentTools).toBe(false);
		expect(takeover.yieldedBuiltins).toEqual(["builtin:subagent"]);
		const cleared = run([{ type: "extensions_loaded", ids: [] }], takeover);
		expect(cleared.builtinSubagentTools).toBeUndefined();
		expect(cleared.yieldedBuiltins).toBeUndefined();
		expect(before.loadedExtensions).toEqual(["builtin:mcp"]);
		expect(after.loadedExtensions).toEqual(["builtin:subagent"]);
		expect(after).not.toBe(before);
	});
	it("replaces project trust without mutating previous state", () => {
		const initial = run([]);
		const undecided: ProjectTrustInfo = { status: "undecided", parentPath: "/parent" };
		const before = run([{ type: "project_trust_changed", trust: undecided }], initial);
		Object.freeze(before);
		Object.freeze(undecided);
		const trusted: ProjectTrustInfo = { status: "trusted", savedPath: "/parent", parentPath: "/parent" };
		const after = run([{ type: "project_trust_changed", trust: trusted }], before);

		expect(initial.projectTrust).toBeUndefined();
		expect(before.projectTrust).toEqual({ status: "undecided", parentPath: "/parent" });
		expect(after).not.toBe(before);
		expect(after.projectTrust).toEqual(trusted);
		expect(after.items).toBe(before.items);
	});

	it("replaces and clears diagnostics without mutating previous state", () => {
		const initial = run([]);
		const diagnostic: SessionDiagnostic = { id: "r1", level: "error", source: "resources", message: "Invalid skill" };
		const before = run([{ type: "diagnostics_changed", diagnostics: [diagnostic] }], initial);
		Object.freeze(before);
		Object.freeze(before.diagnostics);
		Object.freeze(diagnostic);
		const replacement: SessionDiagnostic = { id: "m1", level: "warning", source: "model", message: "Model fallback" };
		const after = run([{ type: "diagnostics_changed", diagnostics: [replacement] }], before);
		const cleared = run([{ type: "diagnostics_changed", diagnostics: [] }], after);

		expect(initial.diagnostics).toEqual([]);
		expect(before.diagnostics).toEqual([diagnostic]);
		expect(after).not.toBe(before);
		expect(after.diagnostics).toEqual([replacement]);
		expect(cleared.diagnostics).toEqual([]);
		expect(after.tools).toBe(before.tools);
	});

	it("streams text and tool call deltas into an assistant item", () => {
		const state = run([
			{ type: "run_started" },
			{
				type: "item_added",
				item: { kind: "assistant", id: "a1", blocks: [], streaming: true, timestamp: 0 },
			},
			{ type: "assistant_delta", itemId: "a1", contentIndex: 0, blockType: "text", delta: "Hel" },
			{ type: "assistant_delta", itemId: "a1", contentIndex: 0, blockType: "text", delta: "lo" },
			{
				type: "assistant_delta",
				itemId: "a1",
				contentIndex: 1,
				blockType: "toolCall",
				delta: "",
				toolCall: { toolCallId: "t1", name: "bash" },
			},
			{ type: "assistant_delta", itemId: "a1", contentIndex: 1, blockType: "toolCall", delta: '{"command":' },
		]);
		const item = state.items[0];
		expect(item?.kind).toBe("assistant");
		if (item?.kind !== "assistant") return;
		expect(item.blocks[0]).toEqual({ type: "text", text: "Hello" });
		expect(item.blocks[1]).toMatchObject({ type: "toolCall", toolCallId: "t1", name: "bash", argsText: '{"command":' });
		expect(state.status).toBe("running");
	});

	it("tracks tool lifecycle and keeps blocked status after the error result", () => {
		const state = run([
			{ type: "tool_started", toolCallId: "t1", name: "bash", args: { command: "rm -rf /" } },
			{ type: "tool_blocked", toolCallId: "t1", reason: "Denied by user" },
			{ type: "tool_ended", toolCallId: "t1", isError: true, output: "blocked", imageCount: 0 },
		]);
		expect(state.tools.t1?.status).toBe("blocked");
		expect(state.tools.t1?.name).toBe("bash");
	});

	it("adds and resolves interactions idempotently", () => {
		const interaction = {
			kind: "confirm" as const,
			id: "i1",
			createdAt: 0,
			title: "Sure?",
			message: "",
		};
		let state = run([
			{ type: "interaction_requested", interaction },
			{ type: "interaction_requested", interaction },
		]);
		expect(state.pendingInteractions).toHaveLength(1);
		state = run([{ type: "interaction_resolved", interactionId: "i1" }], state);
		expect(state.pendingInteractions).toHaveLength(0);
	});

	it("run_settled stops streaming items and returns to idle", () => {
		const state = run([
			{ type: "run_started" },
			{ type: "item_added", item: { kind: "assistant", id: "a1", blocks: [], streaming: true, timestamp: 0 } },
			{ type: "tool_started", toolCallId: "t1", name: "bash", args: {} },
			{ type: "run_settled", aborted: true },
		]);
		expect(state.status).toBe("idle");
		expect(state.lastRunOutcome).toBe("error");
		expect(state.items[0]).toMatchObject({ streaming: false });
		expect(state.tools.t1?.status).toBe("error");
	});

	it("tracks lastRunOutcome across run_settled and clears it on run_started", () => {
		let state = run([{ type: "run_started" }, { type: "run_settled", aborted: false }]);
		expect(state.lastRunOutcome).toBe("completed");

		state = run([{ type: "run_started" }], state);
		expect(state.lastRunOutcome).toBeUndefined();

		state = run([{ type: "run_settled", aborted: false, outcome: "error" }], state);
		expect(state.lastRunOutcome).toBe("error");
	});

	it("does not mutate the previous state", () => {
		const before = run([
			{ type: "item_added", item: { kind: "user", id: "u1", text: "hi", imageCount: 0, timestamp: 0 } },
		]);
		const snapshot = JSON.stringify(before);
		run(
			[{ type: "item_replaced", item: { kind: "user", id: "u1", text: "edited", imageCount: 0, timestamp: 0 } }],
			before,
		);
		expect(JSON.stringify(before)).toBe(snapshot);
	});

	it("stores context usage and MCP status without touching other state", () => {
		const before = run([
			{ type: "item_added", item: { kind: "user", id: "u1", text: "hi", imageCount: 0, timestamp: 0 } },
		]);
		const mcp = { configErrors: [], overridden: [], servers: [] };
		const after = run(
			[
				{ type: "context_usage_changed", usage: { tokens: 1200, contextWindow: 200000, percent: 0.6 } },
				{ type: "mcp_changed", mcp },
			],
			before,
		);
		expect(after.contextUsage).toEqual({ tokens: 1200, contextWindow: 200000, percent: 0.6 });
		expect(after.mcp).toBe(mcp);
		expect(after.items).toBe(before.items);
		expect(run([{ type: "context_usage_changed" }], after).contextUsage).toBeUndefined();
	});

	it("keeps a diff preview that arrives before tool_started, and lets the result replace it", () => {
		const running = run([
			{ type: "tool_diff", toolCallId: "t1", diffs: [{ path: "a", diff: "+1 preview" }] },
			{ type: "tool_started", toolCallId: "t1", name: "edit", args: { path: "a" } },
		]);
		expect(running.tools.t1).toMatchObject({
			name: "edit",
			status: "running",
			diffs: [{ path: "a", diff: "+1 preview" }],
		});
		const kept = run([{ type: "tool_ended", toolCallId: "t1", isError: false, output: "ok", imageCount: 0 }], running);
		expect(kept.tools.t1?.diffs).toEqual([{ path: "a", diff: "+1 preview" }]);
		const replaced = run(
			[
				{
					type: "tool_ended",
					toolCallId: "t1",
					isError: false,
					output: "ok",
					imageCount: 0,
					diffs: [{ path: "a", diff: "+1 actual" }],
				},
			],
			running,
		);
		expect(replaced.tools.t1?.diffs).toEqual([{ path: "a", diff: "+1 actual" }]);
	});
});

it("retains the parent, display and source when a nested tool ends", () => {
	const metadata = {
		parentToolCallId: "p",
		display: { kind: "generic", title: "custom" } as const,
		source: "npm:tools",
	};
	const state = run([
		{ type: "tool_started", toolCallId: "p/1", name: "custom", args: {}, ...metadata },
		{ type: "tool_ended", toolCallId: "p/1", isError: false, output: "ok", imageCount: 0 },
	]);
	expect(state.tools["p/1"]).toMatchObject({ ...metadata, status: "done" });
});

it("ignores future events without changing state identity", () => {
	const state = run([]);
	expect(applySessionEvent(state, { type: "future_event" } as unknown as SessionEvent)).toBe(state);
});

it("takes the available thinking levels from thinking_level_changed when present", () => {
	const base = {
		...createEmptySessionState({ sessionId: "s", cwd: "/" }),
		availableThinkingLevels: ["minimal", "low"],
	};
	const updated = applySessionEvent(base, {
		type: "thinking_level_changed",
		level: "off",
		availableLevels: ["off", "minimal", "low"],
	});
	expect(updated.availableThinkingLevels).toEqual(["off", "minimal", "low"]);
	expect(applySessionEvent(updated, { type: "thinking_level_changed", level: "low" }).availableThinkingLevels).toEqual([
		"off",
		"minimal",
		"low",
	]);
});

it("updates only existing interactions immutably", () => {
	const interaction = {
		id: "tui",
		createdAt: 1,
		kind: "tui",
		revision: 1,
		view: { mode: "terminal", columns: 100, lines: ["before"] },
	} as const;
	const before = run([
		{
			type: "interaction_requested",
			interaction: { ...interaction, view: { ...interaction.view, lines: ["before"] } },
		},
	]);
	Object.freeze(before);
	Object.freeze(before.pendingInteractions);
	Object.freeze(before.pendingInteractions[0]);
	const updated = { ...before.pendingInteractions[0]!, revision: 2 };
	const after = applySessionEvent(before, { type: "interaction_updated", interaction: updated });
	expect(after).not.toBe(before);
	expect(after.pendingInteractions).toEqual([updated]);
	expect(before.pendingInteractions[0]).toMatchObject({ revision: 1 });
	expect(applySessionEvent(before, { type: "interaction_updated", interaction: { ...updated, id: "missing" } })).toBe(
		before,
	);
});

it("replaces tool views before and after tool_started without mutating old states", () => {
	const initial = run([]);
	const early = run([{ type: "tool_view", toolCallId: "x", view: { call: ["call"] } }], initial);
	Object.freeze(early.tools.x);
	Object.freeze(early.tools);
	const started = run([{ type: "tool_started", toolCallId: "x", name: "example", args: {} }], early);
	const changed = run([{ type: "tool_view", toolCallId: "x", view: { result: ["result"] } }], started);
	expect(initial.tools).toEqual({});
	expect(early.tools.x).toMatchObject({ status: "pending", extensionView: { call: ["call"] } });
	expect(started.tools.x?.extensionView).toEqual({ call: ["call"] });
	expect(changed.tools.x).toMatchObject({ name: "example", status: "running", extensionView: { result: ["result"] } });
});

it("sets and removes chrome slots immutably, removing the empty container", () => {
	const header = run([{ type: "extension_chrome_changed", slot: "header", lines: ["header"] }]);
	Object.freeze(header.extensionChrome);
	const both = run([{ type: "extension_chrome_changed", slot: "footer", lines: ["footer"] }], header);
	const footer = run([{ type: "extension_chrome_changed", slot: "header" }], both);
	const empty = run([{ type: "extension_chrome_changed", slot: "footer" }], footer);
	expect(header.extensionChrome).toEqual({ header: ["header"] });
	expect(both.extensionChrome).toEqual({ header: ["header"], footer: ["footer"] });
	expect(footer.extensionChrome).toEqual({ footer: ["footer"] });
	expect(Object.hasOwn(empty, "extensionChrome")).toBe(false);
});

it("fills holes when a toolCall assistant_delta arrives at a non-zero contentIndex", () => {
	const state = run([
		{ type: "item_added", item: { id: "m1", kind: "assistant", blocks: [], streaming: true, timestamp: 1 } },
		{
			type: "assistant_delta",
			itemId: "m1",
			contentIndex: 1,
			blockType: "toolCall",
			delta: '{"cmd":"ls"}',
			toolCall: { toolCallId: "tc1", name: "bash" },
		},
	]);
	const item = state.items[0];
	expect(item?.kind).toBe("assistant");
	if (item?.kind !== "assistant") return;
	expect(item.blocks).toEqual([
		{ type: "text", text: "" },
		{ type: "toolCall", toolCallId: "tc1", name: "bash", args: {}, argsText: '{"cmd":"ls"}' },
	]);
});

it("upserts turn diffs without mutating earlier snapshots", () => {
	const initial = createEmptySessionState({ sessionId: "s", cwd: "/" });
	const first = { id: "a", toolCallIds: ["a"], files: [{ path: "x", diff: "+1 x" }] };
	const next = applySessionEvent(initial, { type: "turn_diff", diff: first });
	Object.freeze(next.turnDiffs);
	const updated = { ...first, files: [] };
	const last = applySessionEvent(next, { type: "turn_diff", diff: updated });
	expect(initial.turnDiffs).toBeUndefined();
	expect(next.turnDiffs).toEqual({ a: first });
	expect(last.turnDiffs).toEqual({ a: updated });
});

it("distinguishes a package recorded at execution from the renderer hint on an old history", () => {
	const start = { type: "tool_started", toolCallId: "t", name: "query", args: {}, source: "npm:other" } as const;
	const end = { type: "tool_ended", toolCallId: "t", isError: false, output: "text", imageCount: 0 } as const;
	const old = run([start, end]);
	expect(old.tools.t?.recordedSource).toBeUndefined();
	const partial = run([
		start,
		{ type: "tool_updated", toolCallId: "t", output: "stream", recordedSource: "npm:actual" },
	]);
	expect(partial.tools.t?.recordedSource).toBe("npm:actual");
	expect(run([end], partial).tools.t?.recordedSource).toBe("npm:actual");
	const running = run([{ ...start, recordedSource: "npm:actual" }]);
	expect(run([start], running).tools.t?.recordedSource).toBeUndefined();
	expect(run([end], running).tools.t?.recordedSource).toBe("npm:actual");
	expect(run([{ ...end, recordedSource: "npm:actual" }]).tools.t?.recordedSource).toBe("npm:actual");
	expect(old.tools.t?.source).toBe("npm:other");
});

it("drops previous results and renderer provenance when a tool call id is reused", () => {
	const start = { type: "tool_started", toolCallId: "t", name: "query", args: {} } as const;
	const old = run([
		{ ...start, recordedSource: "npm:a", parentToolCallId: "p" },
		{ type: "tool_ended", toolCallId: "t", isError: false, output: "private", imageCount: 1 },
	]);
	const next = run([{ ...start, recordedSource: "npm:b", args: { q: "new" } }], old);
	expect(next.tools.t).toEqual({ toolCallId: "t", name: "query", args: { q: "new" }, status: "running" });
	expect(old.tools.t?.output).toBe("private");
});
