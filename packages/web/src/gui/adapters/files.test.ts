import type { SessionScope } from "@argonium/gui-sdk";
import { type AgentClient, type ConnectionState, createEmptySessionState } from "@argonium/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerSlot } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { watchFileNavigation } from "./file-navigation";
import { createFiles } from "./files";

const connection = { status: "connected", instanceId: "inst-1", capabilities: ["fs"] } as unknown as ConnectionState;
const client = { connection } as unknown as AgentClient;

let stopWatch: (() => void) | undefined;
let unregisterFilesTab: (() => void) | undefined;
const openSpy = vi.fn();

beforeEach(() => {
	openSpy.mockReset();
	const sessionA = createEmptySessionState({ sessionId: "a", cwd: "/repo" });
	const sessionReadOnly = { ...createEmptySessionState({ sessionId: "ro", cwd: "/repo" }), readOnly: true };
	useApp.setState({
		connection,
		activeSessionId: "a",
		sessionStates: { a: sessionA, ro: sessionReadOnly },
	});
	unregisterFilesTab = registerSlot("sidePanel.tab", {
		id: "files",
		icon: () => null,
		title: () => "Files",
		component: () => null,
		commands: {
			"files.open": {
				major: 1,
				run: openSpy,
			},
		},
	});
	stopWatch = watchFileNavigation();
});

afterEach(() => {
	stopWatch?.();
	unregisterFilesTab?.();
	useApp.setState(useApp.getInitialState(), true);
});

it("opens paths with backend display anchors for single lines and ranges", async () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const files = createFiles(bindings);
	const ref = { id: "a", cwd: "/repo", readOnly: false };
	const { scope } = bindings.bind({ kind: "session", owner: ref, display: ref }, { target: "session" });

	await files.open(scope as SessionScope, { path: "src/app.ts" });
	await files.open(scope as SessionScope, { path: "src/app.ts", line: 12 });
	await files.open(scope as SessionScope, { path: "src/app.ts", line: 12, endLine: 20 });

	expect(openSpy).toHaveBeenCalledTimes(3);
	expect(openSpy.mock.calls[0]?.[1]).toEqual({ target: "src/app.ts", relativeTo: "/repo" });
	expect(openSpy.mock.calls[1]?.[1]).toEqual({ target: "src/app.ts:12", relativeTo: "/repo" });
	expect(openSpy.mock.calls[2]?.[1]).toEqual({ target: "src/app.ts#L12-L20", relativeTo: "/repo" });
	expect(openSpy.mock.calls[0]?.[1]).not.toHaveProperty("literal");
});

it("allows readOnly displayed sessions", async () => {
	const roRef = { id: "ro", cwd: "/repo", readOnly: true };
	useApp.setState({ activeSessionId: "ro" });
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const files = createFiles(bindings);
	const { scope } = bindings.bind({ kind: "session", owner: roRef, display: roRef }, { target: "session" });

	await files.open(scope as SessionScope, { path: "README.md", line: 3 });
	expect(openSpy).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/repo" }), {
		target: "README.md:3",
		relativeTo: "/repo",
	});
});

it("rejects invalid paths/lines, forged/stale scopes, and missing file service", async () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const files = createFiles(bindings);
	const ref = { id: "a", cwd: "/repo", readOnly: false };
	const { scope, dispose } = bindings.bind({ kind: "session", owner: ref, display: ref }, { target: "session" });

	await expect(files.open(scope as SessionScope, { path: "" })).rejects.toMatchObject({ code: "invalid" });
	await expect(files.open(scope as SessionScope, { path: "a\0b" })).rejects.toMatchObject({ code: "invalid" });
	await expect(files.open(scope as SessionScope, { path: "a.ts", line: 0 })).rejects.toMatchObject({ code: "invalid" });
	await expect(files.open(scope as SessionScope, { path: "a.ts", line: 5, endLine: 3 })).rejects.toMatchObject({
		code: "invalid",
	});
	await expect(files.open(scope as SessionScope, { path: "a.ts", endLine: 3 })).rejects.toMatchObject({
		code: "invalid",
	});

	const { scope: globalScope } = bindings.bind({ kind: "global" }, { target: "global" });
	await expect(files.open(globalScope as unknown as SessionScope, { path: "a.ts" })).rejects.toMatchObject({
		code: "forbidden",
	});

	const forged = { kind: "session", key: "fake", owner: ref, display: ref, signal: new AbortController().signal };
	await expect(files.open(forged as unknown as SessionScope, { path: "a.ts" })).rejects.toMatchObject({
		code: "forbidden",
	});

	unregisterFilesTab?.();
	await expect(files.open(scope as SessionScope, { path: "a.ts" })).rejects.toMatchObject({ code: "unavailable" });

	dispose();
	await expect(files.open(scope as SessionScope, { path: "a.ts" })).rejects.toMatchObject({ code: "stale" });
});
