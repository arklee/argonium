import type { Json } from "@argonium/gui-sdk";
import {
	type AgentClient,
	AgentClientError,
	applySessionEvent,
	type ConnectionState,
	createEmptySessionState,
} from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { workSessionId } from "@/slots/hooks";
import { isOwnerAvailable, sortedEntries, useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { builtinDefinitions } from "../definitions";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { builtinServices } from "./builtin";
import { createGui } from "./contributions";

const caps = ["ui.extensions"];
const namespace = "builtin:todo";
const policy = { target: "session" as const, extension: namespace };
const owner = { id: "a", cwd: "one", readOnly: false };
const display = { id: "b", cwd: "two", readOnly: true };
const target = { kind: "session" as const, owner, display };
const session = { ...createEmptySessionState({ sessionId: "a", cwd: "one" }), loadedExtensions: [namespace] };
function setup() {
	const connection = { status: "connected", instanceId: "first", capabilities: caps } as ConnectionState;
	const request = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => ({ result: "ok" }));
	const client = {
		connection,
		request,
		hasCapability: (name: string) => caps.includes(name),
	} as unknown as AgentClient;
	const instance = new Activation("builtin:todo", "v1", 0);
	const bindings = new Bindings(instance, client, namespace);
	const b = { ...session, sessionId: "b", parentSessionId: "a", readOnly: true };
	useApp.setState({ connection, activeSessionId: "b", sessionStates: { a: session, b } });
	return { connection, request, client, bindings, instance };
}
afterEach(() => {
	useApp.setState(useApp.getInitialState(), true);
	useSlots.setState(useSlots.getInitialState(), true);
});

it("keeps owner separate from display, global, and the foreground session", async () => {
	const { bindings, request } = setup();
	expect(workSessionId(useApp.getState())).toBe("a");
	const binding = bindings.bind(target, policy);
	useApp.setState({ activeSessionId: "c" });
	expect(await binding.scope.extension!.call("clear", {})).toBe("ok");
	expect(request).toHaveBeenCalledWith("extensions.call", { sessionId: "a", namespace, method: "clear", params: {} });
	binding.dispose();
	await expect(binding.scope.extension!.call("clear")).rejects.toMatchObject({ code: "stale" });
	expect(request).toHaveBeenCalledTimes(1);
	const global = bindings.bind({ kind: "global" }, { ...policy, target: "global" });
	expect(global.scope.extension).toBeUndefined();
});

it("refuses non-JSON, read-only, syncing, unloaded, offline and stale writes without fallback", async () => {
	const { bindings, client, request, connection } = setup();
	const { scope } = bindings.bind(target, policy);
	if (scope.kind !== "session") throw Error();
	const run = () => scope.extension!.call("clear");
	expect(() => bindings.requireWritable({ ...scope })).toThrow("forbidden");
	const cyclic: Record<string, unknown> = {};
	cyclic.x = cyclic;
	for (const value of [new Date(), () => null, NaN, cyclic, [undefined]])
		await expect(scope.extension!.call("set", value as Json)).rejects.toMatchObject({ code: "invalid" });
	useApp.setState({ sessionStates: { a: { ...session, readOnly: true } } });
	await expect(run()).rejects.toMatchObject({ code: "forbidden" });
	useApp.setState({ sessionStates: { a: session }, syncingSessions: { a: true } });
	await expect(run()).rejects.toMatchObject({ code: "syncing" });
	useApp.setState({ syncingSessions: {}, unloadedSessions: { a: true } });
	await expect(run()).rejects.toMatchObject({ code: "stale" });
	useApp.setState({ unloadedSessions: {} });
	Object.assign(client, { connection: { status: "disconnected" } });
	await expect(run()).rejects.toMatchObject({ code: "offline" });
	Object.assign(client, { connection: { ...connection, instanceId: "restarted" } });
	await expect(run()).rejects.toMatchObject({ code: "stale" });
	Object.assign(client, { connection });
	useApp.setState({ sessionStates: { a: { ...session, loadedExtensions: [] } } });
	await expect(run()).rejects.toMatchObject({ code: "unavailable" });
	expect(request).not.toHaveBeenCalled();
});

it.each(["client switch", "backend restart"])(
	"rejects late results and writes after a %s even with the same session id",
	async (change) => {
		const { bindings, client, request, connection } = setup();
		const binding = bindings.bind(target, policy);
		const call = () => binding.scope.extension!.call("change");
		const pending = call();
		const next = change === "client switch" ? { ...connection } : { ...connection, instanceId: "restarted" };
		if (change === "backend restart") Object.assign(client, { connection: next });
		useApp.setState({ connection: next, sessionStates: { a: { ...session } } });
		await expect(pending).rejects.toMatchObject({ code: "stale" });
		await expect(call()).rejects.toMatchObject({ code: "stale" });
		expect(request).toHaveBeenCalledOnce();
		binding.dispose();
	},
);

it("checks the owner policy on reads, before React cleans up a mount", () => {
	const { bindings, instance } = setup();
	const { scope } = bindings.bind(target, policy);
	const gui = createGui(bindings, policy);
	const read = () => bindings.requireAlive(scope);
	const ro = { ...session, readOnly: true };
	useApp.setState({ sessionStates: { a: ro } });
	expect(read).not.toThrow();
	useApp.setState({ syncingSessions: { a: true } });
	expect(read).toThrow("syncing");
	useApp.setState({ syncingSessions: {}, sessionStates: { a: { ...ro, loadedExtensions: [] } } });
	expect(read).toThrow("unavailable");
	expect(() => gui.dialogs!.confirm(scope, { title: "Unavailable" })).toThrow("unavailable");
	if (scope.kind !== "session") throw Error();
	expect(() => gui.composer!.getText(scope)).toThrow("unavailable");
	instance.dispose();
});

it.each(["timeout", "disconnected", "unavailable"] as const)(
	"does not retry %s or deliver a late response to another mount",
	async (code) => {
		const { bindings, request, instance } = setup();
		const { scope } = bindings.bind(target, policy);
		request.mockRejectedValueOnce(new AgentClientError({ code, message: code }));
		await expect(scope.extension!.call("change")).rejects.toMatchObject({ code: "unknown_outcome" });
		expect(request).toHaveBeenCalledTimes(1);
		const pending = scope.extension!.call("change");
		instance.dispose();
		await expect(pending).rejects.toMatchObject({ code: "stale" });
		expect(scope.signal.aborted).toBe(true);
	},
);

it("requires the declared target and capabilities for builtin state", () => {
	const ctx = { capabilities: caps, session };
	const builtin = { target: "session" as const, extension: "builtin:todo", capabilities: ["ui.extensions"] };
	expect(isOwnerAvailable(builtin, { ...ctx, session: { loadedExtensions: ["builtin:todo"] } })).toBe(true);
	expect(isOwnerAvailable(builtin, { ...ctx, capabilities: [] })).toBe(false);
	expect(isOwnerAvailable(builtin, { capabilities: caps })).toBe(false);
});

it("publishes a batch once, keeps discovery order, rejects duplicate keys and releases handles", () => {
	const { instance, client, bindings } = setup();
	const second = new Activation("builtin:second", "v1", 1);
	const gui = createGui(bindings, policy);
	const item = { id: "demo", component: () => null };
	const listeners = vi.fn();
	const off = useSlots.subscribe(listeners);
	try {
		const cancel = gui.add("composer.action", item);
		gui.add("composer.status", item);
		gui.add("sidePanel.tab", { ...item, title: "Title" });
		gui.add("settings.section", { ...item, title: "Settings", scope: "global" });
		cancel();
		cancel();
		expect(() => gui.add("composer.status", item)).toThrow("conflict");
		expect(() => gui.add("composer.status", { ...item, id: "/" })).toThrow("invalid");
		expect(listeners).not.toHaveBeenCalled();
		createGui(new Bindings(second, client), {}).add("composer.status", item);
		second.commit();
		instance.commit();
		expect(listeners).toHaveBeenCalledTimes(2);
		const entries = useSlots.getState().entries;
		expect(entries["composer.action"]).toHaveLength(0);
		expect(sortedEntries(entries["composer.status"]).map((e) => e.id)).toEqual([
			"builtin:todo:demo",
			"builtin:second:demo",
		]);
		expect(entries["settings.section"][0]?.owner?.target).toBe("global");
		instance.dispose();
		second.dispose();
		expect(Object.values(useSlots.getState().entries).flat()).toEqual([]);
	} finally {
		off();
	}
});

it("falls back to local titles and an empty description when label callbacks throw", () => {
	const { instance, bindings } = setup();
	const gui = createGui(bindings, policy);
	const broken = () => {
		throw new Error("label failure");
	};
	gui.add("sidePanel.tab", { id: "tab", title: broken, component: () => null });
	gui.add("settings.section", {
		id: "settings",
		scope: "session",
		title: broken,
		description: broken,
		component: () => null,
	});
	instance.commit();
	const entries = useSlots.getState().entries;
	expect(entries["sidePanel.tab"][0]?.title(t)).toBe("tab");
	expect(entries["settings.section"][0]?.title(t)).toBe("settings");
	expect(entries["settings.section"][0]?.description(t)).toBe("");
	instance.dispose();
});

it("registers the bundled GUI without RPCs, keeping composer order and service isolation", async () => {
	const { client, bindings, request } = setup();
	const catalog = builtinDefinitions(client);
	const activations = catalog.map((entry, i) => new Activation(entry.id, entry.revision, i));
	for (const [i, entry] of catalog.entries()) {
		const instance = activations[i]!;
		const cleanup = await entry.activate(instance);
		if (cleanup) instance.onDispose(cleanup);
		instance.commit();
	}
	const slots = useSlots.getState().entries;
	expect(request).not.toHaveBeenCalled();
	expect(slots["overlay.window"].map((x) => x.id)).toEqual(["pet"]);
	expect(sortedEntries(slots["composer.status"]).map((x) => [x.id, x.order])).toEqual([
		["subagents", 0],
		["goal", 5],
	]);
	expect(slots["transcript.progress"].map((x) => x.id)).toEqual(["todo"]);
	expect(slots["composer.action"].map((x) => [x.id, x.order])).toEqual([["plan-mode", 10]]);
	expect(builtinServices("todo", bindings)).toEqual({});
	expect(builtinServices("ext:builtin:goal", bindings)).toEqual({});
	const external = new Activation("ext:builtin:todo", "v1", 10);
	createGui(new Bindings(external, client, "builtin:todo"), {}).add("composer.status", {
		id: "todo",
		component: () => null,
	});
	external.commit();
	for (const instance of activations) instance.dispose();
	expect(useSlots.getState().entries["composer.status"].map((x) => x.id)).toEqual(["ext:builtin:todo:todo"]);
	external.dispose();
	expect(Object.values(useSlots.getState().entries).flat()).toEqual([]);
});

it("does not grant Goal privilege and routes Plan Mode only to the originating owner", async () => {
	const { client, request, bindings } = setup();
	useApp.setState({ sessionStates: { a: { ...session, planMode: { active: false, planPath: "file" } } } });
	expect(builtinServices("goal", bindings)).toEqual({});
	const other = new Bindings(new Activation("builtin:plan-mode", "bundled", 2), client);
	const plan = builtinServices("plan-mode", other).planMode!;
	const first = bindings.bind(target, policy);
	const second = other.bind(target, { target: "session" });
	if (first.scope.kind !== "session" || second.scope.kind !== "session") throw Error();
	await expect(plan.setActive(first.scope, true)).rejects.toMatchObject({ code: "forbidden" });
	await plan.setActive(second.scope, true);
	expect(request).toHaveBeenCalledWith("sessions.setPlanMode", { sessionId: "a", active: true });
	first.dispose();
	second.dispose();
	await expect(plan.setActive(second.scope, false)).rejects.toMatchObject({ code: "stale" });
	expect(request).toHaveBeenCalledTimes(1);
});

it("Todo uses state events, and never clears B while A is in flight", async () => {
	const { client, instance, request } = setup();
	const namespace = "builtin:todo";
	const item = { items: [{ step: "done", status: "completed" }] };
	const a = applySessionEvent(
		{ ...session, loadedExtensions: [namespace] },
		{ type: "extension_state_changed", namespace, state: item },
	);
	const b = { ...a, sessionId: "b" };
	useApp.setState({ sessionStates: { a, b }, activeSessionId: "a" });
	const policy = { target: "session" as const, extension: namespace, capabilities: ["ui.extensions"] };
	const binding = new Bindings(instance, client, namespace).bind(target, policy);
	const clear = () => binding.scope.extension!.call("clear", {});
	request.mockResolvedValueOnce({ result: { ok: true } });
	expect(await clear()).toEqual({ ok: true });
	expect(useApp.getState().sessionStates.a?.extensionStates?.[namespace]).toEqual(item);
	expect(request).toHaveBeenCalledWith("extensions.call", { sessionId: "a", namespace, method: "clear", params: {} });
	request.mockRejectedValueOnce(new AgentClientError({ code: "internal", message: "no handler" }));
	await expect(clear()).rejects.toMatchObject({ code: "failed" });
	useApp.setState({ sessionStates: { a: { ...a, loadedExtensions: ["replacement"] }, b } });
	await expect(clear()).rejects.toMatchObject({ code: "unavailable" });
	expect(request).toHaveBeenCalledTimes(2);
	useApp.setState({ sessionStates: { a, b } });
	const late = clear();
	const cleared = applySessionEvent(a, { type: "extension_state_changed", namespace });
	binding.dispose();
	useApp.setState({ activeSessionId: "b", sessionStates: { a: cleared, b } });
	await expect(late).rejects.toMatchObject({ code: "stale" });
	expect(useApp.getState().sessionStates.a?.extensionStates?.[namespace]).toBeUndefined();
	expect(useApp.getState().sessionStates.b?.extensionStates?.[namespace]).toEqual(item);
});
