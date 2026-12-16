import type { SessionScope } from "@argonium/gui-sdk";
import {
	type AgentClient,
	type ConnectionState,
	createEmptySessionState,
	type EnvironmentInfo,
} from "@argonium/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getComposerTarget, registerComposer, watchComposer } from "@/lib/composer-insert";
import { useApp } from "@/stores/app";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { createComposer, useMentionSources } from "./composer";

const environment = { id: "local" } as EnvironmentInfo;
const connection = {
	status: "connected",
	instanceId: "inst-1",
	environment,
	capabilities: [],
} as unknown as ConnectionState;
const client = { connection } as unknown as AgentClient;

let stopWatch: (() => void) | undefined;

beforeEach(() => {
	useMentionSources.setState({ entries: [] });
	const sessionA = createEmptySessionState({ sessionId: "a", cwd: "/repo" });
	const sessionRo = { ...createEmptySessionState({ sessionId: "ro", cwd: "/repo" }), readOnly: true };
	useApp.setState({
		connection,
		environment,
		activeSessionId: "a",
		sessionStates: { a: sessionA, ro: sessionRo },
	});
	stopWatch = watchComposer();
});

afterEach(() => {
	stopWatch?.();
	useMentionSources.setState({ entries: [] });
	useApp.setState(useApp.getInitialState(), true);
});

it("reads, sets, and inserts text in the bound session composer", () => {
	let currentText = "hello";
	const setTextSpy = vi.fn((t: string) => {
		currentText = t;
		return true;
	});
	const insertTextSpy = vi.fn((t: string) => {
		currentText += t;
		return true;
	});
	const unmountComposer = registerComposer(getComposerTarget()!, {
		insert: () => true,
		addPath: () => true,
		getText: () => currentText,
		setText: setTextSpy,
		insertText: insertTextSpy,
	});

	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const composer = createComposer(bindings, { target: "session" });
	const ref = { id: "a", cwd: "/repo", readOnly: false };
	const { scope } = bindings.bind({ kind: "session", owner: ref, display: ref }, { target: "session" });
	const sessionScope = scope as SessionScope;

	expect(composer.getText(sessionScope)).toBe("hello");
	composer.insertText(sessionScope, " world");
	expect(insertTextSpy).toHaveBeenCalledWith(" world");
	expect(composer.getText(sessionScope)).toBe("hello world");

	composer.setText(sessionScope, "replaced");
	expect(setTextSpy).toHaveBeenCalledWith("replaced");
	expect(composer.getText(sessionScope)).toBe("replaced");

	unmountComposer?.();
	expect(() => composer.getText(sessionScope)).toThrowError(expect.objectContaining({ code: "unavailable" }));
});

it("rejects readOnly, offline, and stale scopes with exact GuiErrorCode", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const composer = createComposer(bindings, { target: "session" });

	const roRef = { id: "ro", cwd: "/repo", readOnly: true };
	const { scope: roScope } = bindings.bind({ kind: "session", owner: roRef, display: roRef }, { target: "session" });
	expect(() => composer.setText(roScope as SessionScope, "x")).toThrowError(
		expect.objectContaining({ code: "forbidden" }),
	);
	expect(() => composer.insertText(roScope as SessionScope, "x")).toThrowError(
		expect.objectContaining({ code: "forbidden" }),
	);

	const { scope: globalScope } = bindings.bind({ kind: "global" }, { target: "global" });
	expect(() => composer.getText(globalScope as unknown as SessionScope)).toThrowError(
		expect.objectContaining({ code: "forbidden" }),
	);

	const refA = { id: "a", cwd: "/repo", readOnly: false };
	const { scope: scopeA, dispose } = bindings.bind(
		{ kind: "session", owner: refA, display: refA },
		{ target: "session" },
	);
	useApp.setState({ connection: { status: "reconnecting" } as unknown as ConnectionState });
	const offlineClient = { connection: { status: "reconnecting" } } as unknown as AgentClient;
	const offlineBindings = new Bindings(instance, offlineClient);
	const offlineComposer = createComposer(offlineBindings, { target: "session" });
	const { scope: offlineScope } = offlineBindings.bind(
		{ kind: "session", owner: refA, display: refA },
		{ target: "session" },
	);
	expect(() => offlineComposer.getText(offlineScope as SessionScope)).toThrowError(
		expect.objectContaining({ code: "offline" }),
	);

	dispose();
	expect(() => composer.getText(scopeA as SessionScope)).toThrowError(expect.objectContaining({ code: "stale" }));
});

it("rejects late mention registrations even if the initial batch was empty", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const composer = createComposer(new Bindings(instance, client), { target: "session" });
	instance.commit();
	expect(() => composer.registerMention(() => [])).toThrowError(expect.objectContaining({ code: "stale" }));
});

it("stages mention sources before commit and removes them on dispose", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const composer = createComposer(bindings, { target: "session" });

	const source = vi.fn(() => [{ id: "1", name: "helper", description: "Helper agent" }]);
	const dispose = composer.registerMention(source);
	expect(useMentionSources.getState().entries).toHaveLength(0);

	instance.commit();
	expect(useMentionSources.getState().entries).toHaveLength(1);
	expect(useMentionSources.getState().entries[0]?.source).toBe(source);

	dispose();
	expect(useMentionSources.getState().entries).toHaveLength(0);
});
