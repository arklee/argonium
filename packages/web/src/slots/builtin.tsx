import { ChartPie, FileText, GitBranch, ListTodo, ListTree, SquareTerminal } from "lucide-react";
import { ContextPanel } from "@/components/ContextPanel";
import { ExecutionPanel } from "@/components/ExecutionPanel";
import { FileEditorMainView, FilesTab } from "@/components/FilePanel";
import { GitTab } from "@/components/GitTab";
import { JobsPanel } from "@/components/JobsPanel";
import { TerminalTab } from "@/components/TerminalTab";
import { canExpandEditor, fileNavigationService } from "@/gui/adapters/file-navigation";
import { gitHistoryCommand, openTerminalCommand } from "@/gui/adapters/panel-commands";
import { registerSlot } from "./registry";

/**
 * Built-in features registered into the GUI slots (decisions D28). They use the same slots an extension would,
 * owned by the built-in extension or backend capability they depend on.
 */

let registered = false;

/** Registers the built-in entries once. */
export function registerBuiltinSlots(): void {
	if (registered) return;
	registered = true;

	registerSlot("sidePanel.tab", {
		id: "files",
		order: 10,
		icon: FileText,
		title: (t) => t("sidePanel.files"),
		component: FilesTab,
		commands: { "files.open": fileNavigationService },
		main: { scope: "workspace", component: FileEditorMainView, canExpand: canExpandEditor },
	});
	registerSlot("sidePanel.tab", {
		id: "git",
		order: 20,
		owner: { capability: "git" },
		icon: GitBranch,
		title: (t) => t("sidePanel.git"),
		component: GitTab,
		keepAlive: true,
		commands: { "git.history": gitHistoryCommand },
	});
	registerSlot("sidePanel.tab", {
		id: "terminal",
		order: 30,
		owner: { capability: "terminal" },
		icon: SquareTerminal,
		title: (t) => t("sidePanel.terminal"),
		component: TerminalTab,
		commands: { "terminal.open": openTerminalCommand },
	});
	registerSlot("sidePanel.tab", {
		id: "jobs",
		order: 35,
		owner: { capability: "jobs.inspect" },
		icon: ListTodo,
		title: (t) => t("jobs.title"),
		component: JobsPanel,
	});
	registerSlot("sidePanel.tab", {
		id: "execution",
		order: 45,
		icon: ListTree,
		title: (t) => t("execution.title"),
		component: ExecutionPanel,
	});
	registerSlot("sidePanel.tab", {
		id: "context",
		order: 50,
		owner: { capability: "sessions.contextBreakdown" },
		icon: ChartPie,
		title: (t) => t("context.title"),
		component: ContextPanel,
	});
}
