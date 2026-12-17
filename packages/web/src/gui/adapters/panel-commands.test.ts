import { type AgentClient, createEmptySessionState, type EnvironmentInfo } from "@argonium/shared";
import { GitBranch } from "lucide-react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerSlot, useSlots } from "@/slots/registry";
import * as app from "@/stores/app";
import { useGitWorkspace } from "@/stores/git-workspace";
import { useSidePanel } from "@/stores/side-panel";

import { gitHistory, gitHistoryCommand, openTerminal, openTerminalCommand } from "./panel-commands";
import { watchWorkspaces } from "./workspaces";

const cwd = "/repo";
const a = createEmptySessionState({ sessionId: "a", cwd });
const b = createEmptySessionState({ sessionId: "b", cwd });
const environment = { id: "local" } as EnvironmentInfo;
const connection = {
	status: "connected" as const,
	environment,
	capabilities: ["git", "terminal", "terminal.startDir"],
};
const tab = { icon: GitBranch, component: () => null, title: () => "test" };
const terminal = {
	...tab,
	id: "terminal",
	owner: { capability: "terminal" as const },
	commands: { "terminal.open": openTerminalCommand },
};

beforeEach(() => {
	app.useApp.setState({ connection, environment, activeSessionId: "a", sessionStates: { a, b } });
	useSidePanel.getState().show("files");
	return watchWorkspaces();
});

afterEach(() => {
	vi.restoreAllMocks();
	useSlots.setState(useSlots.getInitialState(), true);
	app.useApp.setState(app.useApp.getInitialState(), true);
	useGitWorkspace.setState(useGitWorkspace.getInitialState(), true);

	useSidePanel.setState(useSidePanel.getInitialState(), true);
});

it("reveals Git history only through a registered compatible provider with its own capability", () => {
	const git = { ...tab, id: "git", owner: { capability: "git" as const } };
	registerSlot("sidePanel.tab", { ...git, commands: { "git.history": { ...gitHistoryCommand, major: 2 } } });
	expect(gitHistory.get()).toBeUndefined();
	registerSlot("sidePanel.tab", { ...git, commands: { "git.history": gitHistoryCommand } });
	const bound = gitHistory.get()!;
	expect(bound.open("/other/a.ts")).toBe(true);
	expect(useGitWorkspace.getState().byCwd[cwd]?.fileHistory?.path).toBe("/other/a.ts");
	expect(useSidePanel.getState()).toMatchObject({ open: true, tab: "git" });
	app.useApp.setState({ connection: { ...connection, capabilities: [] } });
	expect(gitHistory.get()).toBeUndefined();
	expect(bound.open("/late")).toBe(false);
	expect(useGitWorkspace.getState().byCwd[cwd]?.fileHistory?.path).toBe("/other/a.ts");
});

function holdCreation() {
	let reply!: (value: { terminalId: string }) => void;
	const request = vi.fn(
		() =>
			new Promise<{ terminalId: string }>((resolve) => {
				reply = resolve;
			}),
	);
	vi.spyOn(app, "getClient").mockReturnValue({ request, connection } as unknown as AgentClient);
	return {
		request,
		async finish() {
			reply({ terminalId: "new" });
			await new Promise((resolve) => setTimeout(resolve, 0));
		},
	};
}

it("requires terminal.startDir and keeps the workspace distinct from the shell directory", async () => {
	registerSlot("sidePanel.tab", terminal);
	app.useApp.setState({ connection: { ...connection, capabilities: ["terminal"] } });
	expect(openTerminal.get()).toBeUndefined();
	app.useApp.setState({ connection });
	const { request, finish } = holdCreation();
	openTerminal.get()!.open("/repo/nested");
	await finish();
	expect(request).toHaveBeenCalledWith("terminal.create", { cwd, startDir: "/repo/nested", cols: 80, rows: 24 });
	expect(useSidePanel.getState().tabs.at(-1)?.terminal?.getState().terminalId).toBe("new");
	expect(useSidePanel.getState()).toMatchObject({ open: true, tab: "terminal" });
});

it("still selects the requested terminal when the user opens the terminal tab while waiting", async () => {
	registerSlot("sidePanel.tab", terminal);

	const { finish } = holdCreation();
	openTerminal.get()!.open("/repo/nested");
	useSidePanel.getState().show("terminal");
	await finish();
	expect(useSidePanel.getState().tabs.at(-1)?.terminal?.getState().terminalId).toBe("new");
});

it.each(["session", "caller", "provider", "close", "other tab", "reconnect"])(
	"a late terminal creation after %s cannot take focus, change selection or close the PTY",
	async (reason) => {
		registerSlot("sidePanel.tab", terminal);
		const { request, finish } = holdCreation();
		const source = new AbortController();
		openTerminal.get()!.open(cwd, source.signal);
		if (reason === "session") {
			app.useApp.setState({ activeSessionId: "b" });
			app.useApp.setState({ activeSessionId: "a" });
		} else if (reason === "caller") source.abort();
		else if (reason === "provider") registerSlot("sidePanel.tab", { ...terminal });
		else if (reason === "close") {
			useSidePanel.getState().setOpen(false);
			useSidePanel.getState().setOpen(true);
		} else if (reason === "other tab") {
			useSidePanel.getState().show("git");
			useSidePanel.getState().show("files");
		} else app.useApp.setState({ connection: { ...connection } });
		const before = useSidePanel.getState();
		await finish();
		expect(request).toHaveBeenCalledTimes(1);
		expect(useSidePanel.getState().selected).toBe(before.selected);
		expect(useSidePanel.getState()).toBe(before);
	},
);

it("reserves each terminal in click order and routes late replies only to the original session and tab", async () => {
	registerSlot("sidePanel.tab", terminal);
	const pending: Array<(value: { terminalId: string }) => void> = [];
	const request = vi.fn(() => new Promise<{ terminalId: string }>((resolve) => pending.push(resolve)));
	vi.spyOn(app, "getClient").mockReturnValue({ request, connection } as unknown as AgentClient);
	const command = openTerminal.get()!;
	command.open(cwd);
	command.open(cwd);
	const [_, one, two] = useSidePanel.getState().tabs;
	expect([one, two].map((t) => t?.terminal?.getState().index)).toEqual([1, 2]);
	expect(useSidePanel.getState().selected).toBe(two!.key);
	useSidePanel.getState().closeTab(one!.key);
	app.useApp.setState({ activeSessionId: "b" });
	useSidePanel.getState().show("git");
	const before = useSidePanel.getState();
	pending[1]!({ terminalId: "second" });
	pending[0]!({ terminalId: "first" });
	await Promise.resolve();
	expect(useSidePanel.getState()).toBe(before);
	app.useApp.setState({ activeSessionId: "a" });
	const restored = useSidePanel.getState();
	expect(restored.selected).toBe(two!.key);
	expect(restored.tabs.at(-1)?.terminal?.getState().terminalId).toBe("second");
	expect(restored.detached[0]?.terminal?.getState().terminalId).toBe("first");
	restored.selectTab(one!);
	expect(useSidePanel.getState().detached).toHaveLength(0);
	expect(request).toHaveBeenCalledTimes(2);
});
