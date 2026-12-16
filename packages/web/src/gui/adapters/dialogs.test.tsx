import { type AgentClient, type ConnectionState, createEmptySessionState } from "@argonium/shared";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useApp } from "@/stores/app";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { createDialogs, GuiDialogHost, useGuiDialogs } from "./dialogs";

vi.mock("react-i18next", async (importOriginal) => ({
	...(await importOriginal<typeof import("react-i18next")>()),
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/ui/dialog", () => ({
	Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
	DialogContent: ({ children }: { children?: ReactNode }) => <div data-dialog-content>{children}</div>,
	DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
	DialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
	DialogFooter: ({ children }: { children?: ReactNode }) => <footer>{children}</footer>,
}));

const connection = { status: "connected", instanceId: "inst-1", capabilities: [] } as unknown as ConnectionState;
const client = { connection } as unknown as AgentClient;

beforeEach(() => {
	useGuiDialogs.setState({ queue: [] });
	const sessionA = createEmptySessionState({ sessionId: "a", cwd: "/repo" });
	useApp.setState({ connection, activeSessionId: "a", sessionStates: { a: sessionA } });
});

afterEach(() => {
	useGuiDialogs.setState({ queue: [] });
	useApp.setState(useApp.getInitialState(), true);
});

it("queues confirm, prompt, and select dialogs FIFO and settles on resolution", async () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const dialogs = createDialogs(bindings);
	const ref = { id: "a", cwd: "/repo", readOnly: false };
	const { scope } = bindings.bind({ kind: "session", owner: ref, display: ref }, { target: "session" });

	const p1 = dialogs.confirm(scope, { title: "Delete item?", description: "Cannot undo", danger: true });
	const p2 = dialogs.prompt(scope, { title: "Edit goal", defaultValue: "Ship it", multiline: true });
	const p3 = dialogs.select(scope, {
		title: "Pick target",
		options: [
			{ value: "one", label: "One", group: "Group A" },
			{ value: "two", label: "Two", description: "Second option", group: "Group A" },
		],
		current: "two",
	});

	expect(useGuiDialogs.getState().queue).toHaveLength(3);
	const html1 = renderToStaticMarkup(<GuiDialogHost />);
	expect(html1).toContain("Delete item?");
	expect(html1).toContain("Cannot undo");

	const first = useGuiDialogs.getState().queue[0]!;
	if (first.kind === "confirm") first.resolve(true);
	await expect(p1).resolves.toBe(true);

	expect(useGuiDialogs.getState().queue).toHaveLength(2);
	const html2 = renderToStaticMarkup(<GuiDialogHost />);
	expect(html2).toContain("Edit goal");
	expect(html2).toContain("<textarea");
	expect(html2).toContain("Ship it");

	const second = useGuiDialogs.getState().queue[0]!;
	if (second.kind === "prompt") second.resolve("Updated goal");
	await expect(p2).resolves.toBe("Updated goal");

	const html3 = renderToStaticMarkup(<GuiDialogHost />);
	expect(html3).toContain("Pick target");
	expect(html3).toContain("Group A");
	expect(html3).toContain("Second option");

	const third = useGuiDialogs.getState().queue[0]!;
	if (third.kind === "select") third.resolve("one");
	await expect(p3).resolves.toBe("one");
	expect(useGuiDialogs.getState().queue).toHaveLength(0);
});

it("closes active and queued dialogs and resolves false/undefined when scope aborts", async () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const dialogs = createDialogs(bindings);
	const { scope, dispose } = bindings.bind({ kind: "global" }, { target: "global" });

	const c = dialogs.confirm(scope, { title: "Confirm?" });
	const p = dialogs.prompt(scope, { title: "Prompt?", secret: true });
	const s = dialogs.select(scope, { title: "Select?", options: [{ value: "a", label: "A" }] });

	expect(useGuiDialogs.getState().queue).toHaveLength(3);
	dispose();

	await expect(c).resolves.toBe(false);
	await expect(p).resolves.toBeUndefined();
	await expect(s).resolves.toBeUndefined();
	expect(useGuiDialogs.getState().queue).toHaveLength(0);
});

it("rejects invalid options and forged/stale scopes", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const dialogs = createDialogs(bindings);
	const { scope, dispose } = bindings.bind({ kind: "global" }, { target: "global" });

	expect(() => dialogs.confirm(scope, { title: "  " })).toThrowError(expect.objectContaining({ code: "invalid" }));
	expect(() => dialogs.select(scope, { title: "Pick", options: [] })).toThrowError(
		expect.objectContaining({ code: "invalid" }),
	);

	const forged = { kind: "global", key: "fake", signal: new AbortController().signal };
	expect(() => dialogs.confirm(forged as never, { title: "Hi" })).toThrowError(
		expect.objectContaining({ code: "forbidden" }),
	);

	dispose();
	expect(() => dialogs.confirm(scope, { title: "Hi" })).toThrowError(expect.objectContaining({ code: "stale" }));
});

it("validates JS extensions' optional fields and refuses to show secrets as plain text", () => {
	const bindings = new Bindings(new Activation("ext:demo", "v1", 0), client);
	const dialogs = createDialogs(bindings);
	const { scope } = bindings.bind({ kind: "global" }, { target: "global" });
	for (const call of [
		() => dialogs.confirm(scope, { title: "Check", description: {} } as never),
		() => dialogs.confirm(scope, { title: "Check", confirmLabel: 2 } as never),
		() => dialogs.prompt(scope, { title: "Token", secret: true, multiline: true } as never),
		() => dialogs.prompt(scope, { title: "Token", secret: "false" } as never),
		() => dialogs.prompt(scope, { title: "Text", defaultValue: {} } as never),
		() => dialogs.select(scope, { title: "Pick", options: [{ value: "a", label: "A", group: 1 }] } as never),
		() => dialogs.select(scope, { title: "Pick", options: [{ value: "a", label: "A", description: {} }] } as never),
	])
		expect(call).toThrowError(expect.objectContaining({ code: "invalid" }));
	expect(useGuiDialogs.getState().queue).toHaveLength(0);
});

it("snapshots prompts and renders interleaved groups in keyboard order", async () => {
	const bindings = new Bindings(new Activation("ext:demo", "v1", 0), client);
	const dialogs = createDialogs(bindings);
	const { scope, dispose } = bindings.bind({ kind: "global" }, { target: "global" });
	const prompt = { title: "Secret", secret: true };
	const first = dialogs.prompt(scope, prompt);
	prompt.secret = false;
	expect(renderToStaticMarkup(<GuiDialogHost />)).toContain('type="password"');
	const options = [
		{ value: "a", label: "First", group: "1" },
		{ value: "b", label: "Third", group: "2" },
		{ value: "c", label: "Second", group: "1" },
	];
	const next = dialogs.select(scope, { title: "Select", options });
	options[0]!.label = "Changed";
	options.length = 0;
	const active = useGuiDialogs.getState().queue[0]!;
	if (active.kind !== "prompt") throw new Error("expected prompt");
	active.resolve(undefined);
	await expect(first).resolves.toBeUndefined();
	const html = renderToStaticMarkup(<GuiDialogHost />);
	expect(html).toMatch(/data-index="0".*First.*data-index="1".*Second.*data-index="2".*Third/);
	dispose();
	await expect(next).resolves.toBeUndefined();
});
