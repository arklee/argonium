import type { ToolRecord } from "@argonium/gui-sdk";
import { type AgentClient, type ConnectionState, createEmptySessionState } from "@argonium/shared";
import React, { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TranscriptSessionContext } from "@/lib/transcript/session-context";
import type { NoticeItem } from "@/lib/transcript/types";
import { useApp } from "@/stores/app";
import type { ToolView } from "@/tools/registry";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { createRenderers, MessagePresentation, ToolPresentation } from "./renderers";

vi.mock("react-i18next", async (importOriginal) => ({
	...(await importOriginal<typeof import("react-i18next")>()),
	useTranslation: () => ({ t: (key: string) => key }),
}));

const namespace = "demo.plugin";
const declaration = { moduleHash: "v1", contributes: [] };
const capabilities = ["ui.extensions", "ui.extensions.client"];
const connection = { status: "connected", instanceId: "test", capabilities } as ConnectionState;
const session = {
	...createEmptySessionState({ sessionId: "target", cwd: "project" }),
	extensionClients: { [namespace]: declaration, second: declaration },
};
const source = "npm:@demo/tools";
const tool = {
	toolCallId: "script/1",
	parentToolCallId: "script",
	source,
	recordedSource: source,
	name: "search",
	status: "running" as const,
	args: { query: "books" },
	output: "1 partial result",
	waitingNamespaces: ["not-public"],
};
const view: ToolView = {
	...tool,
	tool,
	display: { kind: "generic", title: "Search" },
	argsText: '{"query":"boo',
	children: [],
	renderChildren: () => null,
};
const call = { source, name: tool.name, component: () => <b>custom</b> };
const notice: NoticeItem = {
	kind: "notice",
	variant: "custom",
	id: "n1",
	title: "demo.plugin:note",
	text: "plain text",
	timestamp: 50,
};
const activations: Activation[] = [];

function setup(id = namespace) {
	const instance = new Activation(`ext:${id}`, "v1", 0);
	activations.push(instance);
	const bindings = new Bindings(instance, { connection } as AgentClient, id);
	const renderers = createRenderers(bindings, { capabilities, client: { namespace: id, moduleHash: "v1" } });
	return { instance, renderers };
}

function render(content: ReactNode, id = "target") {
	return renderToStaticMarkup(
		<TranscriptSessionContext.Provider value={id}>{content}</TranscriptSessionContext.Provider>,
	);
}

function toolCard(data = view) {
	return <ToolPresentation view={data} fallback="native" />;
}

beforeEach(() => {
	// Read the published client snapshot during static rendering, rather than Zustand's empty SSR initial state.
	vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, getSnapshot) => getSnapshot());
	useApp.setState({ connection, activeSessionId: "foreground", sessionStates: { target: session } });
});
afterEach(() => {
	for (const instance of activations.splice(0)) instance.dispose();
	useApp.setState(useApp.getInitialState(), true);
	vi.restoreAllMocks();
});

it("publishes only at commit, rejects duplicates and withdraws individually or on activation disposal", () => {
	const { instance, renderers } = setup();
	const remove = renderers.tool(call);
	expect(() => renderers.tool(call)).toThrow("conflict");
	remove();
	const revoke = renderers.tool(call);
	expect(render(toolCard())).toBe("native");
	instance.commit();
	expect(render(toolCard())).toContain("custom");
	expect(() => renderers.tool(call)).toThrow("stale");
	revoke();
	expect(render(toolCard())).toBe("native");
	const next = setup();
	next.renderers.tool(call);
	next.instance.commit();
	instance.dispose();
	expect(render(toolCard())).toContain("custom");
	next.instance.dispose();
	expect(render(toolCard())).toBe("native");
});

it("only shares the matching nested call, including partial output, with a copy of its arguments", () => {
	const { instance, renderers } = setup();
	const component = vi.fn(({ tool }: { tool: ToolRecord }) => {
		(tool.args as { query: string }).query = "modified";
		return <b>{tool.output}</b>;
	});
	renderers.tool({ ...call, component });
	instance.commit();
	const html = render(toolCard());
	expect(html).toContain("1 partial result");
	expect(html).not.toContain("native");
	expect(html).toContain("tools.rawView");
	expect(view.args).toEqual({ query: "books" });
	expect(component.mock.calls[0]?.[0]).toEqual({
		tool: {
			name: "search",
			toolCallId: "script/1",
			parentToolCallId: "script",
			source,
			args: { query: "modified" },
			argsText: '{"query":"boo',
			status: "running",
			output: "1 partial result",
		},
	});
});

it("declines inferred history, uncertain sources, pi self-rendering, mismatched records and uncloneable arguments", () => {
	const { instance, renderers } = setup();
	for (const source of [
		"builtin",
		"local",
		"",
		"npm:",
		"git:repo path",
		"https://example.org/u/r",
		"ssh://example.org/u/r",
	])
		expect(() => renderers.tool({ ...call, source })).toThrow("invalid");
	renderers.tool(call);
	instance.commit();
	for (const override of [
		{ source: undefined },
		{ name: "other" },
		{ tool: undefined },
		{ tool: { ...tool, recordedSource: undefined } },
		{ tool: { ...tool, recordedSource: "npm:other" } },
		{ tool: { ...tool, source: "npm:other" } },
		{ tool: { ...tool, toolCallId: "script/2" } },
		{ tool: { ...tool, name: "other" } },
		{ tool: { ...tool, extensionView: { call: ["ANSI"] } } },
		{ tool: { ...tool, extensionView: { result: ["ANSI"] } } },
		{ args: () => "not JSON" },
	])
		expect(render(toolCard({ ...view, ...override }))).toBe("native");
});

it("matches a literal package version without claiming other versions", () => {
	const { instance, renderers } = setup();
	const source = "npm:@demo/tools@1";
	renderers.tool({ ...call, source });
	instance.commit();
	expect(render(toolCard())).toBe("native");
	expect(render(toolCard({ ...view, source, tool: { ...tool, source, recordedSource: source } }))).toContain("custom");
});

it("requires one available registration in the displayed session and ignores foreground declarations", () => {
	const { instance, renderers } = setup();
	renderers.tool(call);
	instance.commit();
	expect(renderToStaticMarkup(toolCard())).toBe("native");
	expect(render(toolCard(), "foreground")).toBe("native");
	expect(render(toolCard())).toContain("custom");
	const second = setup("second");
	second.renderers.tool(call);
	second.instance.commit();
	expect(render(toolCard())).toBe("native");
	second.instance.dispose();
	expect(render(toolCard())).toContain("custom");
	useApp.setState({ unloadedSessions: { target: true } });
	expect(render(toolCard())).toBe("native");
	useApp.setState({ unloadedSessions: {}, syncingSessions: { target: true } });
	expect(render(toolCard())).toBe("native");
	useApp.setState({ syncingSessions: {}, connection: { status: "disconnected", reason: "test" } });
	expect(render(toolCard())).toBe("native");
	useApp.setState({ connection: { ...connection, capabilities: [] } as ConnectionState });
	expect(render(toolCard())).toBe("native");
	useApp.setState({
		connection,
		sessionStates: {
			foreground: { ...session, sessionId: "foreground" },
			target: { ...session, extensionClients: { [namespace]: { ...declaration, moduleHash: "v2" } } },
		},
	});
	expect(render(toolCard())).toBe("native");
});

it("limits messages to custom types owned by this namespace and defers to pi's own view", () => {
	const { instance, renderers } = setup();
	const message = (item: NoticeItem) => render(<MessagePresentation item={item} fallback="native" />);
	for (const customType of ["other:note", "Extension", "demo.plugin2:note"])
		expect(() => renderers.message({ customType, component: call.component })).toThrow("forbidden");
	renderers.message({ customType: notice.title, component: ({ message }) => <b>{message.text}</b> });
	instance.commit();
	expect(message(notice)).toContain("plain text");
	expect(message(notice)).not.toContain("native");
	expect(message({ ...notice, title: namespace })).toBe("native");
	expect(message({ ...notice, variant: "info" })).toBe("native");
	expect(message({ ...notice, lines: ["ANSI"] })).toBe("native");
	instance.dispose();
	expect(message(notice)).toBe("native");
});
