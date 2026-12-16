import { createWorkspaceStore } from "./workspace";

interface TerminalWorkspace {
	terminal?: string;
}

interface TerminalActions {
	setActiveTerminal(cwd: string, terminalId: string | undefined): void;
}

export const useTerminalWorkspace = createWorkspaceStore<TerminalWorkspace, TerminalActions>({}, (patch) => ({
	setActiveTerminal(cwd, terminalId) {
		patch(cwd, () => ({ terminal: terminalId }));
	},
}));
