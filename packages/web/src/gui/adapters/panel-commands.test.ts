import { type AgentClient, createEmptySessionState, type EnvironmentInfo } from "@argonium/shared";
import { GitBranch } from "lucide-react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerSlot, useSlots } from "@/slots/registry";
import * as app from "@/stores/app";
import { useGitWorkspace } from "@/stores/git-workspace";
import { useSidePanel } from "@/stores/side-panel";
import { useTerminalWorkspace } from "@/stores/terminal-workspace";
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
	useTerminalWorkspace.setState(useTerminalWorkspace.getInitialState(), true);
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
	expect(useTerminalWorkspace.getState().byCwd[cwd]?.terminal).toBe("new");
	expect(useSidePanel.getState()).toMatchObject({ open: true, tab: "terminal" });
});

it("still selects the requested terminal when the user opens the terminal tab while waiting", async () => {
	registerSlot("sidePanel.tab", terminal);
	useTerminalWorkspace.getState().setActiveTerminal(cwd, "old");
	const { finish } = holdCreation();
	openTerminal.get()!.open("/repo/nested");
	useSidePanel.getState().show("terminal");
	await finish();
	expect(useTerminalWorkspace.getState().byCwd[cwd]?.terminal).toBe("new");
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
		expect(useTerminalWorkspace.getState().byCwd[cwd]).toBeUndefined();
		expect(useSidePanel.getState()).toBe(before);
	},
);
