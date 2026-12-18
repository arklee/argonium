import type { SessionScope } from "@argonium/gui-sdk";
import {
	type AgentClient,
	applySessionEvent,
	type ConnectionState,
	createEmptySessionState,
	type SessionState,
	type SubagentRecord,
} from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { instanceMention, routeMention } from "@/lib/subagent-mentions";
import { nativeSubagentOwner, useNativeLinks } from "@/lib/subagents";
import { isOwnerAvailable, useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { createGui } from "./contributions";
import { createSubagentViews, externalItems, legacyControls, legacyItems, nativeItems } from "./subagent-source";
import { registerNativeSubagents } from "./subagents";

const namespace = "probe";
const declaration = { moduleHash: "v1", contributes: [] };
const external = { target: "session" as const, client: { namespace, moduleHash: "v1" } };
const owner = { id: "a", cwd: "repo", readOnly: false };
const target = { kind: "session" as const, owner, display: owner };
const record: SubagentRecord = {
	id: "worker",
	handle: "bravo",
	status: "running",
	mode: "foreground",
	agent: "Explore",
	description: "inspect",
	prompt: "Read",
	origin: "tool",
	round: 1,
	inheritContext: false,
	createdAt: 1,
	sessionId: "b",
	sessionPath: "path-b",
};
const session = applySessionEvent(
	{
		...createEmptySessionState({ sessionId: owner.id, cwd: owner.cwd }),
		loadedExtensions: ["builtin:subagent"],
		extensionClients: { [namespace]: declaration },
	},
	{ type: "subagent_changed", subagent: record },
);

function setup(isNative = true) {
	const capabilities = ["subagents", "subagents.async", "subagents.mention", "ui.extensions.client", "ui.extensions"];
	const connection = { status: "connected", instanceId: "one", capabilities } as ConnectionState;
	const request = vi.fn(
		async (method: string, _params: unknown): Promise<unknown> =>
			method === "subagents.list" ? { agents: [{ name: "Explore" }] } : { disposition: "steered", result: "ok" },
	);
	const client = {
		connection,
		request,
		hasCapability: (cap: string) => capabilities.includes(cap),
	} as unknown as AgentClient;
	const instance = new Activation(isNative ? "builtin:subagents" : "ext:probe", "v1", 0);
	const bindings = new Bindings(instance, client, isNative ? undefined : namespace);
	const policy = isNative ? nativeSubagentOwner : external;
	const binding = bindings.bind(target, policy, isNative ? undefined : declaration);
	const views = createSubagentViews(bindings, policy, "subagents");
	useApp.setState({
		connection,
		activeSessionId: "a",
		sessionStates: { a: session, d: { ...session, sessionId: "d" } },
	});
	return { instance, bindings, scope: binding.scope as SessionScope, views, client, request, connection, capabilities };
}
afterEach(() => {
	useApp.setState(useApp.getInitialState(), true);
	useSlots.setState(useSlots.getInitialState(), true);
	useSidePanel.setState(useSidePanel.getInitialState(), true);
});

it("registers one scoped source transactionally, yields to native tools and removes all of its views on disposal", () => {
	const { instance, bindings, capabilities, client } = setup(false);
	const native = new Activation("builtin:subagents", "bundled", 0);
	registerNativeSubagents(new Bindings(native, client));
	native.commit();
	const gui = createGui(bindings, external);
	const dispose = gui.subagents!.register(() => []);
	expect(() => gui.subagents!.register(() => [])).toThrow("conflict");
	const tabs = (state = session) =>
		useSlots
			.getState()
			.entries["sidePanel.tab"].filter(({ owner }) => isOwnerAvailable(owner, { capabilities, session: state }))
			.map(({ id }) => id);
	const alternate = { ...session, builtinSubagentTools: false };
	expect(tabs(alternate)).toEqual([]);
	instance.commit();
	expect(tabs()).toEqual(["subagents"]);
	expect(tabs(alternate)).toEqual(["subagents:probe"]);
	expect(tabs({ ...alternate, extensionClients: { probe: { ...declaration, moduleHash: "v2" } } })).toEqual([]);
	expect(() => gui.subagents!.register(() => [])).toThrow("stale");
	const unbind = useSidePanel.getState().bindHost({ activeSession: () => session, coversMain: () => false });
	useSidePanel.getState().expandTab("a", "subagents:probe");
	expect(useSidePanel.getState().mainViews).toHaveLength(1);
	dispose();
	instance.dispose();
	expect(tabs(alternate)).toEqual([]);
	expect(useSidePanel.getState().mainViews).toEqual([]);
	native.dispose();
	expect(useNativeLinks.getState().links).toBeUndefined();
	expect(Object.values(useSlots.getState().entries).flat()).toEqual([]);
	unbind();
});

it("keeps selection and pending drafts with the owner through moves and transient drops, forgetting them on withdrawal", () => {
	const { instance, views, connection } = setup();
	instance.commit();
	const stop = views.watch();
	views.open("a", "worker");
	const draft = views.draft("a", "worker");
	draft.update("message", true);
	useApp.setState({ activeSessionId: "d" });
	views.open("a", "wrong");
	views.open("d", "second");
	expect(views.draft("d", "worker").read().text).toBe("");
	expect(views.draft("a", "second").read().text).toBe("");
	useApp.setState({ connection: undefined });
	useApp.setState({ connection, activeSessionId: "a" });
	expect(views.useSelection.getState().selected).toEqual(
		new Map([
			["a", "worker"],
			["d", "second"],
		]),
	);
	expect(views.draft("a", "worker").read()).toEqual({ text: "message", sending: true });
	useApp.setState({ unloadedSessions: { a: true } });
	expect(views.useSelection.getState().selected.has("a")).toBe(false);
	expect(views.draft("a", "worker").read().text).toBe("");
	useApp.setState({
		sessionStates: {
			...useApp.getState().sessionStates,
			d: { ...session, sessionId: "d", builtinSubagentTools: false },
		},
	});
	expect(views.useSelection.getState().selected.size).toBe(0);
	stop();
	instance.dispose();
});

it("only offers external continuation after a round with a resumable session", () => {
	const { instance, views, scope } = setup();
	instance.commit();
	const row: SubagentRecord = {
		...record,
		sessionPath: undefined,
		sessionId: undefined,
		external: { task: "test", transport: "acp", resumable: true },
	};
	const active = nativeItems(views, scope, [row], true)[0]!;
	expect(active.stop).toBeDefined();
	expect(active.steer).toBeUndefined();
	expect(active.transcript).toBeUndefined();
	const done = { ...row, status: "completed" as const };
	expect(nativeItems(views, scope, [done], true)[0]?.steer).toBeDefined();
	expect(nativeItems(views, scope, [done], true, false)[0]?.steer).toBeUndefined();
	expect(nativeItems(views, scope, [row], true, false)[0]?.stop).toBeDefined();
	expect(
		nativeItems(views, scope, [{ ...done, external: { ...row.external!, resumable: false } }], true)[0]?.steer,
	).toBeUndefined();
	instance.dispose();
});

it.each(["running", "queued", "completed", "interrupted"] as const)(
	"routes %s solely by parent and record, fencing stale writes",
	async (status) => {
		const { instance, views, scope, request, client, connection } = setup();
		instance.commit();
		const row = { ...record, status };
		const state = { ...session, subagents: [row] };
		useApp.setState({ sessionStates: { a: state } });
		const item = nativeItems(views, scope, [row], true)[0]!;
		expect(await item.steer!("update")).toBe(true);
		expect(request).toHaveBeenCalledWith("subagents.steer", {
			sessionId: "a",
			target: "worker",
			text: "update",
			clientMessageId: expect.any(String),
		});
		if (status === "running") {
			item.background!();
			expect(request).toHaveBeenLastCalledWith("subagents.background", { sessionId: "a", target: "worker" });
		}
		if (status === "running" || status === "queued") {
			item.stop!();
			expect(request).toHaveBeenLastCalledWith("subagents.stop", { sessionId: "a", target: "worker" });
		} else expect(item.stop).toBeUndefined();
		useApp.setState({ sessionStates: { a: { ...state, subagents: [{ ...row, activity: "working" }] } } });
		expect(await item.steer!("same round")).toBe(true);
		request.mockClear();
		useApp.setState({ sessionStates: { a: { ...state, subagents: [{ ...row, round: row.round + 1 }] } } });
		expect(await item.steer!("old round")).toBe(false);
		useApp.setState({ activeSessionId: "d", sessionStates: { a: state } });
		expect(await item.steer!("wrong owner")).toBe(false);
		useApp.setState({ activeSessionId: "a", syncingSessions: { a: true } });
		expect(await item.steer!("not synced")).toBe(false);
		useApp.setState({
			syncingSessions: {},
			sessionStates: { a: { ...state, subagents: [{ ...row, sessionId: "new-child" }] } },
		});
		expect(await item.steer!("old item")).toBe(false);
		useApp.setState({ sessionStates: { a: state } });
		const restart = { ...connection, instanceId: "new" };
		Object.assign(client, { connection: restart });
		useApp.setState({ connection: restart });
		expect(await item.steer!("old instance")).toBe(false);
		instance.dispose();
		expect(request).not.toHaveBeenCalled();
	},
);

it("does not grant native actions or paths to a third-party projection, including a matching record id", async () => {
	const { instance, scope, views, request } = setup(false);
	instance.commit();
	const extra = {
		...record,
		transcript: { path: "other" },
		steer: async (text: string) => {
			await scope.extension!.call("send", { id: record.id, text });
		},
	};
	const entries = Object.assign([extra], { map: () => [extra] });
	const item = externalItems(views, scope, entries, true)[0]!;
	expect(item).not.toHaveProperty("transcript");
	expect(item).not.toHaveProperty("sessionPath");
	expect(item.background).toBeUndefined();
	expect(item.stop).toBeUndefined();
	expect(externalItems(views, scope, [extra], false)[0]?.steer).toBeUndefined();
	expect(() => externalItems(views, scope, [extra, extra], true)).toThrow("invalid");
	expect(await item.steer!("hello")).toBe(true);
	expect(request).toHaveBeenCalledWith("extensions.call", {
		sessionId: "a",
		namespace,
		method: "send",
		params: { id: record.id, text: "hello" },
	});
	instance.dispose();
	expect(await item.steer!("late")).toBe(false);
	expect(request).toHaveBeenCalledTimes(1);
});

it("preserves legacy rows without a prompt fallback and hides resume without a saved native session", () => {
	const { instance, views, scope } = setup();
	const tools = {
		call: {
			toolCallId: "call",
			name: "subagent",
			args: {},
			status: "done",
			display: {
				kind: "subagent",
				mode: "single",
				title: "old",
				runs: [{ agent: "old", task: "old job", sessionPath: "p", status: "done" }],
			},
		},
	} satisfies SessionState["tools"];
	const [row] = legacyItems(tools, true);
	expect(legacyItems({ other: { ...tools.call, recordedSource: "npm:other" } }, true)).toEqual([]);
	expect(legacyItems({ other: { ...tools.call, name: "other" } }, true)).toEqual([]);
	expect(row).toMatchObject({ id: "legacy:call:0", status: "completed", transcript: { path: "p" } });
	expect(row?.steer).toBeUndefined();
	expect(
		nativeItems(views, scope, [{ ...record, status: "failed", sessionPath: undefined }], true)[0]?.steer,
	).toBeUndefined();
	instance.dispose();
});

it("only steers or aborts a verified running child on a synchronous backend", async () => {
	const { instance, scope, views, request, capabilities } = setup();
	instance.commit();
	capabilities.splice(capabilities.indexOf("subagents.async"), 1, "subagents.steer");
	const tools: SessionState["tools"] = {
		call: {
			toolCallId: "call",
			name: "subagent",
			args: {},
			status: "running",
			display: {
				kind: "subagent",
				mode: "single",
				title: "old",
				runs: [{ agent: "old", task: "job", sessionId: "b", sessionPath: "p", status: "running" }],
			},
		},
	};
	const parent = { ...session, tools, subagents: undefined };
	const child: SessionState = {
		...createEmptySessionState({ sessionId: "b", sessionPath: "p", cwd: "repo" }),
		readOnly: true,
		parentSessionId: "a",
		status: "running",
	};
	const row = legacyItems(tools, false)[0]!;
	expect(legacyItems(tools, true)[0]?.status).toBe("interrupted");
	useApp.setState({ sessionStates: { a: parent } });
	expect(legacyControls(views, scope, row).stop).toBeUndefined();
	useApp.setState({ sessionStates: { a: parent, b: child } });
	const live = legacyControls(views, scope, row);
	live.stop!();
	expect(request).toHaveBeenCalledWith("sessions.abort", { sessionId: "b" });
	expect(await live.steer!("redirect")).toBe(true);
	expect(request).toHaveBeenCalledWith("sessions.prompt", {
		sessionId: "b",
		text: "redirect",
		streamingBehavior: "steer",
		clientMessageId: expect.any(String),
	});
	request.mockClear();
	for (const stale of [
		{ ...child, parentSessionId: "d" },
		{ ...child, readOnly: false },
		{ ...child, status: "idle" as const },
	]) {
		useApp.setState({ sessionStates: { a: parent, b: stale } });
		live.stop!();
		expect(await live.steer!("late")).toBe(false);
	}
	useApp.setState({ sessionStates: { a: parent, b: child } });
	capabilities.splice(capabilities.indexOf("subagents.steer"), 1);
	expect(legacyControls(views, scope, row).steer).toBeUndefined();
	expect(await live.steer!("unavailable")).toBe(false);
	capabilities.push("subagents.async", "subagents.steer");
	expect(legacyControls(views, scope, row).stop).toBeUndefined();
	live.stop!();
	expect(await live.steer!("no fallback")).toBe(false);
	expect(request).not.toHaveBeenCalled();
	instance.dispose();
});

it("keeps ordinary prompts, file references, images and disabled or replaced mentions out of the agent route", async () => {
	const { client, request, instance } = setup();
	for (const text of ["@src/file.ts check", "@bravo", "hello @bravo"]) {
		expect(await routeMention(client, session, text, undefined, 0)).toEqual({ kind: "prompt", text });
	}
	expect(await routeMention(client, session, "@main message", undefined, 0)).toEqual({
		kind: "prompt",
		text: "message",
	});
	for (const state of [
		{ ...session, builtinSubagentTools: false },
		{ ...session, loadedExtensions: [] },
	]) {
		expect(await routeMention(client, state, "@Explore task", undefined, 0)).toEqual({
			kind: "prompt",
			text: "@Explore task",
		});
	}
	expect(await routeMention(client, session, "@bravo task", undefined, 1)).toMatchObject({ kind: "prompt" });
	expect(await routeMention(client, session, "@bravo task", "steer", 0)).toEqual({ kind: "mention", target: "bravo" });
	expect(request).not.toHaveBeenCalled();
	expect(await routeMention(client, session, "@Explore task", undefined, 0)).toEqual({
		kind: "mention",
		target: "Explore",
	});
	expect(await routeMention(client, session, "@unknown task", undefined, 0)).toEqual({
		kind: "prompt",
		text: "@unknown task",
	});
	instance.dispose();
});

it("keeps legacy instance handles reachable without stealing the new-task mention", () => {
	expect(instanceMention({ ...record, handle: "explore" }, new Set())).toBe(record.id);
	expect(instanceMention(record, new Set(["bravo"]))).toBe(record.id);
	expect(instanceMention({ ...record, handle: "explore-1" }, new Set(["explore"]))).toBe("explore-1");
});

it("blocks both external types and existing sessions in restricted modes while keeping native delegation", async () => {
	const { client, request, instance } = setup();
	request.mockResolvedValue({ agents: [{ name: "codex", transport: "cli" }, { name: "explore" }] });
	const active = {
		...session,
		subagents: [
			{
				...record,
				handle: "codex-1",
				agent: "codex",
				external: { transport: "cli" as const, task: "x", resumable: true },
			},
		],
	};
	for (const state of [
		{ ...active, planMode: { active: true, planPath: "p" } },
		{ ...active, permissionMode: "read-only" as const },
	]) {
		for (const target of ["codex", "codex-1", record.id])
			expect(await routeMention(client, state, `@${target} task`, undefined, 0)).toEqual({ kind: "blocked" });
		expect(await routeMention(client, state, "@explore task", undefined, 0)).toEqual({
			kind: "mention",
			target: "explore",
		});
	}
	expect(await routeMention(client, active, "@codex task", undefined, 0)).toEqual({ kind: "mention", target: "codex" });
	instance.dispose();
});
