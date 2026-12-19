import { type AgentClient, createEmptySessionState, type McpStatus } from "@argonium/shared";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { openMcpPanel } from "@/components/McpPanel";
import { isOwnerAvailable, useSlots } from "@/slots/registry";
import * as app from "@/stores/app";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { builtinDefinitions } from "../definitions";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { sessionActions } from "./header";
import { bindMcpConfig } from "./mcp-settings";

const mcp: McpStatus = {
	servers: [
		{
			name: "shared",
			source: "config",
			transport: "stdio",
			enabled: false,
			exposure: "direct",
			state: "disabled",
			oauth: false,
			hasResources: false,
			tools: [],
		},
	],
	configErrors: [],
	overridden: [],
};
const session = {
	...createEmptySessionState({ sessionId: "a", cwd: "project" }),
	loadedExtensions: ["builtin:mcp"],
	mcp,
};
const owner = { id: "a", cwd: "project", readOnly: false };
const target = { kind: "session", owner, display: owner } as const;
const policy = { extension: "builtin:mcp", target: "session" } as const;
function setup() {
	const request = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => ({}));
	const client = {
		connection: { status: "connected", instanceId: "one", capabilities: [] },
		request,
	} as unknown as AgentClient;
	useApp.setState({
		connection: client.connection,
		activeSessionId: "b",
		sessionStates: { a: session, b: { ...session, sessionId: "b" } },
	});
	const instance = new Activation("builtin:mcp", "bundled", 1);
	const bindings = new Bindings(instance, client);
	const { scope } = bindings.bind(target, policy);
	const global = bindings.bind({ kind: "global" }, { extension: policy.extension, target: "global" });
	if (scope.kind !== "session" || global.scope.kind !== "global") throw Error();
	return {
		request,
		client,
		instance,
		bindings,
		scope,
		global: global.scope,
		actions: sessionActions({ scope, bindings }),
	};
}
afterEach(() => {
	vi.restoreAllMocks();
	useApp.setState(useApp.getInitialState(), true);
	useSettings.setState(useSettings.getInitialState(), true);
	useSlots.setState(useSlots.getInitialState(), true);
});

it("publishes MCP header and settings for the gateway capability without requiring an extension", async () => {
	const { client } = setup();
	const definitions = builtinDefinitions(client).filter((entry) =>
		["builtin:mcp", "builtin:diagnostics"].includes(entry.id),
	);
	const instances = definitions.map((e, i) => new Activation(e.id, e.revision, i));
	for (const [index, entry] of definitions.entries()) await entry.activate(instances[index]!);
	expect(Object.values(useSlots.getState().entries).flat()).toEqual([]);
	for (const instance of instances) instance.commit();
	const entries = useSlots.getState().entries;
	expect(entries["header.action"].map((entry) => [entry.id, entry.position])).toEqual([
		["diagnostics", "status"],
		["mcp", "controls"],
	]);
	expect(entries["settings.section"].map((entry) => [entry.id, entry.order])).toEqual([["mcp", 75]]);
	const header = entries["header.action"][1]!.owner;
	const settings = entries["settings.section"][0]!.owner;
	const ctx = { capabilities: ["mcp"], session: { loadedExtensions: [] } };
	expect(isOwnerAvailable(header, ctx)).toBe(true);
	expect(isOwnerAvailable(settings, ctx)).toBe(true);
	expect(isOwnerAvailable(settings, { capabilities: [] })).toBe(false);
	expect(isOwnerAvailable(header, { capabilities: ["mcp"] })).toBe(false);
	expect(isOwnerAvailable(header, { capabilities: [], session })).toBe(false);
	for (const instance of instances) instance.dispose();
	expect(Object.values(useSlots.getState().entries).flat()).toEqual([]);
	expect(openMcpPanel("a")).toBe(false);
});

it("keeps a session exposure override separate from the project server default", async () => {
	const { request, actions, global, bindings } = setup();
	useSettings.setState({ cwd: "repo", scope: "project" });
	const config = bindMcpConfig({ bindings, scope: global }, "repo", global.signal);
	await actions.mcp("shared", "exposure", "hidden");
	const edit = {
		scope: "project",
		cwd: "repo",
		name: "shared",
		create: false,
		form: { transport: "stdio", command: "example" },
		exposure: "deferred",
	} as const;
	await config.saveServer(edit);
	expect(request.mock.calls).toEqual([
		["sessions.mcpAction", { sessionId: "a", server: "shared", action: "exposure", exposure: "hidden" }],
		["mcp.config.saveServer", edit],
	]);
});

it("routes toggles and diagnostics to the displayed session, defaults only to the selected settings project", async () => {
	const { request, actions, global, bindings } = setup();
	const update = vi.fn(async () => {});
	useSettings.setState({ cwd: "settings-project", updateArgonProject: update });
	const config = bindMcpConfig({ bindings, scope: global }, "settings-project", global.signal);
	await actions.mcp("shared", "enable");
	await actions.clear();
	useApp.setState({ activeSessionId: undefined, sessionStates: {} });
	await config.setEnabled("shared", false);
	await config.load({ scope: "project", cwd: "settings-project" });
	await config.setProjectDefaults({ shared: true });
	expect(request.mock.calls).toEqual([
		["sessions.mcpAction", { sessionId: "a", server: "shared", action: "enable" }],
		["sessions.clearDiagnostics", { sessionId: "a" }],
		["mcp.config.setEnabled", { name: "shared", enabled: false }],
		["mcp.config.getText", { scope: "project", cwd: "settings-project" }],
	]);
	expect(update).toHaveBeenCalledWith({ mcpServers: { shared: true } });
	expect(() => config.load({ scope: "project", cwd: "project" })).toThrow("forbidden");
	useSettings.setState({ cwd: "project" });
	expect(() => config.setEnabled("shared", true)).toThrow("stale");
	expect(request).toHaveBeenCalledTimes(4);
});

it("does not borrow authority across global, session or instance boundaries", async () => {
	const { bindings, global, scope, client, request, instance, actions } = setup();
	const other = new Bindings(new Activation("builtin:diagnostics", "bundled", 0), client);
	expect(() => other.requireGlobal(global)).toThrow("forbidden");
	expect(() => bindings.requireGlobal({ ...global })).toThrow("forbidden");
	expect(() => bindings.requireGlobal(scope as never)).toThrow("forbidden");
	expect(() => bindings.requireWritable(global as never)).toThrow("forbidden");
	const config = bindMcpConfig({ bindings, scope: global }, undefined, global.signal);
	instance.dispose();
	expect(() => config.setEnabled("shared", true)).toThrow("stale");
	expect(actions.available()).toBe(false);
	await actions.mcp("shared", "disable");
	await actions.clear();
	expect(request).not.toHaveBeenCalled();
});

it("refuses unavailable, removed, read-only, syncing and disconnected header actions and ignores late failures", async () => {
	const error = vi.spyOn(toast, "error").mockReturnValue(0);
	const { request, client, instance, actions } = setup();
	await actions.mcp("missing", "disable");
	useApp.setState({ sessionStates: { a: { ...session, loadedExtensions: [] } } });
	await actions.mcp("shared", "enable");
	useApp.setState({ sessionStates: { a: { ...session, readOnly: true } } });
	await actions.clear();
	useApp.setState({ sessionStates: { a: session }, syncingSessions: { a: true } });
	await actions.mcp("shared", "enable");
	useApp.setState({ syncingSessions: {} });
	const { connection } = client;
	Object.assign(client, { connection: { status: "disconnected" } });
	await actions.clear();
	expect(request).not.toHaveBeenCalled();
	expect(error).toHaveBeenCalledTimes(5);
	Object.assign(client, { connection });
	request.mockResolvedValueOnce({ error: "gone" });
	const late = actions.mcp("shared", "enable");
	instance.dispose();
	await late;
	expect(request).toHaveBeenCalledOnce();
	expect(error).toHaveBeenCalledTimes(5);
});

it("retains a settings mount over a transport drop but rejects offline writes and obsolete scopes", async () => {
	const { bindings, client, global, request } = setup();
	const config = bindMcpConfig({ bindings, scope: global }, undefined, global.signal);
	const online = client.connection;
	const change = (connection: typeof online) => {
		Object.assign(client, { connection });
		useApp.setState({ connection });
	};
	const edit = () => config.save({ scope: "global", text: "{}", version: "v1" });
	expect(config.current()).toBe(true);
	change({ status: "disconnected" } as typeof online);
	expect(config.current()).toBe(false);
	expect(edit).toThrow("offline");
	expect(() => config.setEnabled("shared", true)).toThrow("offline");
	expect(request).not.toHaveBeenCalled();
	change({ ...online });
	expect(config.current()).toBe(true);
	await config.read();
	expect(request.mock.calls.map(([method]) => method)).toEqual(["mcp.config.get"]);
	change({ ...online, instanceId: "new" } as typeof online);
	expect(config.current()).toBe(false);
	expect(edit).toThrow("stale");
	expect(request).toHaveBeenCalledOnce();
});

it("reports a failed settings load for retry, then ignores a stale failure after switching projects", async () => {
	const { client, request } = setup();
	vi.spyOn(app, "getClient").mockReturnValue(client);
	const notify = vi.spyOn(toast, "error").mockReturnValue(0);
	useSettings.setState({ section: "mcp", cwd: "a" });
	const { refreshSettings } = useSettings.getState();
	request.mockRejectedValueOnce(new Error("cannot read"));
	await refreshSettings();
	expect(useSettings.getState().settingsError).toContain("cannot read");
	let fail!: (error: Error) => void;
	request.mockReturnValueOnce(
		new Promise((_, reject) => {
			fail = reject;
		}),
	);
	const first = refreshSettings();
	useSettings.setState({ cwd: "b" });
	request.mockResolvedValueOnce({ project: { cwd: "b" } });
	await refreshSettings();
	fail(new Error("stale"));
	await first;
	expect(useSettings.getState().settingsError).toBeUndefined();
	expect(useSettings.getState().settings?.project?.cwd).toBe("b");
	expect(notify).not.toHaveBeenCalled();
});
