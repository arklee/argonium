import { currentPage, popPage } from "@/gui/runtime/navigation";
import { watchComposer } from "@/lib/composer-insert";
import { useApp } from "@/stores/app";
import { moveDrafts, pruneDrafts } from "@/stores/editor-drafts";
import { useFileWorkspace } from "@/stores/file-workspace";
import { useGitWorkspace } from "@/stores/git-workspace";
import { useReviewComments } from "@/stores/review-comments";
import { useSidePanel } from "@/stores/side-panel";
import { useTerminalWorkspace } from "@/stores/terminal-workspace";
import { watchFileNavigation } from "./file-navigation";
import { gitHistory, openTerminal } from "./panel-commands";

function snapshot() {
	return {
		files: useFileWorkspace.getState().byCwd,
		git: useGitWorkspace.getState().byCwd,
		terminal: useTerminalWorkspace.getState().byCwd,
		review: useReviewComments.getState(),
	};
}

/** Move the buffers before publishing the new tab paths: the old paths are pruned synchronously. */
export function moveWorkspacePath(cwd: string, from: string, to: string) {
	moveDrafts(cwd, from, to);
	useGitWorkspace.getState().pathMoved(cwd, from, to);
	useFileWorkspace.getState().pathMoved(cwd, from, to);
}

export function removeWorkspacePath(cwd: string, path: string) {
	useGitWorkspace.getState().pathRemoved(cwd, path);
	useFileWorkspace.getState().pathRemoved(cwd, path);
}

/** Only the active environment's workspaces are visible to the panel, Quick Open and comment trays. */
export function watchWorkspaces() {
	const inactive = new Map<string, ReturnType<typeof snapshot>>();
	let switching = false;
	const stopEnvironment = useApp.subscribe((next, prev) => {
		const from = prev.environment?.id;
		const to = next.environment?.id;
		// A transport retry keeps the environment, even while disconnected.
		if (from === to) return;
		if (from !== undefined) inactive.set(from, snapshot());
		const saved = to === undefined ? undefined : inactive.get(to);
		if (to !== undefined) inactive.delete(to);
		useSidePanel.setState({ mainViews: [] });
		useGitWorkspace.setState({ byCwd: saved?.git ?? {} });
		useTerminalWorkspace.setState({ byCwd: saved?.terminal ?? {} });
		useReviewComments.setState(saved?.review ?? useReviewComments.getInitialState(), true);
		// Swapping two environments with the same cwd is not a file close in either of them.
		switching = true;
		try {
			useFileWorkspace.setState({ byCwd: saved?.files ?? {} });
		} finally {
			switching = false;
		}
	});
	// The last close can unmount both views. Cleanup belongs to the workspace, not either component.
	const stopFiles = useFileWorkspace.subscribe((next, prev) => {
		if (switching || next.byCwd === prev.byCwd) return;
		for (const [cwd, { files }] of Object.entries(next.byCwd)) {
			const previous = prev.byCwd[cwd]?.files;
			if (!previous || previous === files) continue;
			if (previous.length && !files.length) {
				const { mainViews } = useSidePanel.getState();
				const page = currentPage(mainViews, undefined, cwd);
				if (page?.tab === "files") useSidePanel.setState({ mainViews: popPage(mainViews, page) });
			}
			pruneDrafts(cwd, new Set(files.flatMap((file) => (file.resolved ? [file.resolved] : []))));
		}
	});
	const commands = [watchComposer(), watchFileNavigation(), gitHistory.watch(), openTerminal.watch()];
	return () => {
		for (const stop of commands) stop();
		stopEnvironment();
		stopFiles();
	};
}
