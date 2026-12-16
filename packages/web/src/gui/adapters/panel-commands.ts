import { toast } from "sonner";
import { t } from "@/i18n";
import { startTerminal } from "@/lib/terminal-session";
import { getClient, useApp } from "@/stores/app";
import { useGitWorkspace } from "@/stores/git-workspace";
import { useSidePanel } from "@/stores/side-panel";
import { useTerminalWorkspace } from "@/stores/terminal-workspace";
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

export const openTerminalCommand: NonNullable<WorkspaceCommands["terminal.open"]> = {
	major: 1,
	requires: "terminal.startDir",
	async run({ cwd, signal }, startDir) {
		// Never undo a newer navigation or close a PTY just because the requesting view went away.
		if (!useSidePanel.getState().open) return;
		let visible = true;
		const stop = useSidePanel.subscribe((next, previous) => {
			if (!next.open || (next.tab !== previous.tab && next.tab !== "terminal")) visible = false;
		});
		const current = () => !signal.aborted && visible;
		try {
			const client = getClient();
			if (client.connection !== useApp.getState().connection) return;
			await startTerminal(client, cwd, {
				startDir,
				onReady(terminalId) {
					if (!current() || client.connection !== useApp.getState().connection) return;
					useTerminalWorkspace.getState().setActiveTerminal(cwd, terminalId);
					useSidePanel.getState().show("terminal");
				},
			});
		} catch (error) {
			if (current())
				toast.error(t("terminal.createFailed", { error: error instanceof Error ? error.message : String(error) }));
		} finally {
			stop();
		}
	},
};
