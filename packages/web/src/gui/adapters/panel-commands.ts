import { toast } from "sonner";
import { t } from "@/i18n";

import { getClient, useApp } from "@/stores/app";
import { useGitWorkspace } from "@/stores/git-workspace";
import { useSidePanel } from "@/stores/side-panel";
import { terminalLaunch } from "@/stores/terminal-workspace";
import { workspaceScope } from "@/stores/workspace";
import { bindWorkspaceCommand, type WorkspaceCommands } from "./workspace-command";

export const gitHistory = bindWorkspaceCommand("git", "git.history", 1);
export const openTerminal = bindWorkspaceCommand("terminal", "terminal.open", 1);

export const gitHistoryCommand: NonNullable<WorkspaceCommands["git.history"]> = {
	major: 1,
	run({ cwd }, path) {
		useGitWorkspace.getState().openFileHistory(cwd, path);
		useSidePanel.getState().show("git");
	},
};

/** Create the tab synchronously. Resolving a launch changes only its own content, never navigation. */
export async function newTerminal(cwd: string, startDir?: string, signal?: AbortSignal) {
	const panel = useSidePanel.getState();
	const app = useApp.getState();
	if (
		!app.activeSessionId ||
		app.sessionStates[app.activeSessionId]?.cwd !== cwd ||
		app.connection?.status !== "connected"
	)
		return;
	const client = getClient();
	const connection = client.connection;
	if (
		!panel.open ||
		signal?.aborted ||
		connection !== app.connection ||
		connection.status !== "connected" ||
		!connection.capabilities.includes("terminal")
	)
		return;
	const index =
		1 + Math.max(0, ...[...panel.tabs, ...panel.detached].map((tab) => tab.terminal?.getState().index ?? 0));
	const terminal = terminalLaunch(index, workspaceScope(app));
	const key = `pty:${crypto.randomUUID()}`;
	panel.selectTab({ key, slot: "terminal", terminal });
	try {
		const { terminalId, title: initialTitle } = await client.request("terminal.create", {
			cwd,
			cols: 80,
			rows: 24,
			...(startDir === undefined ? {} : { startDir }),
		});
		terminal.ready(terminalId, initialTitle);
	} catch (error) {
		const message = t("terminal.createFailed", { error: error instanceof Error ? error.message : String(error) });
		terminal.setState({ error: message });
		if (useSidePanel.getState().selected === key && useSidePanel.getState().open && !signal?.aborted)
			toast.error(message);
	}
}

export const openTerminalCommand: NonNullable<WorkspaceCommands["terminal.open"]> = {
	major: 1,
	requires: "terminal.startDir",
	run({ cwd, signal }, startDir) {
		void newTerminal(cwd, startDir, signal);
	},
};
