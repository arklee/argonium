import { currentPage, popPage } from "@/gui/runtime/navigation";
import { watchComposer } from "@/lib/composer-insert";
import { useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { moveDrafts, pruneDrafts } from "@/stores/editor-drafts";
import { useFileWorkspace } from "@/stores/file-workspace";
import { useGitWorkspace } from "@/stores/git-workspace";
import { watchInteractionDrafts } from "@/stores/interaction-drafts";
import { useReviewComments } from "@/stores/review-comments";
import { emptyPanel, useSidePanel } from "@/stores/side-panel";
import { restoreTerminals } from "@/stores/terminal-workspace";
import { workspaceScope } from "@/stores/workspace";
import { watchFileNavigation } from "./file-navigation";
import { gitHistory, openTerminal } from "./panel-commands";

function snapshot() {
	const { open, tab, tabs, selected, detached, mainViews } = useSidePanel.getState();
	return {
		panel: { open, tab, tabs, selected, detached, mainViews },
		files: useFileWorkspace.getState().byCwd,
		git: useGitWorkspace.getState().byCwd,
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

/** Only the active session's workspaces are visible to the panel, Quick Open and comment trays. */
export function watchWorkspaces() {
	const inactive = new Map<string, ReturnType<typeof snapshot>>();
	let switching = false;
	const stopEnvironment = useApp.subscribe((next, prev) => {
		if (
			next.gatewayUrl === prev.gatewayUrl &&
			next.environment?.id === prev.environment?.id &&
			next.activeSessionId === prev.activeSessionId &&
			(!next.activeSessionId ||
				next.sessionStates[next.activeSessionId]?.cwd === prev.sessionStates[next.activeSessionId]?.cwd)
		)
			return;
		const from = workspaceScope(prev);
		const to = workspaceScope(next);
		// A transport retry keeps the environment, even while disconnected.
		if (from === to) return;
		if (from !== undefined) inactive.set(from, snapshot());
		const saved = to === undefined ? undefined : inactive.get(to);
		if (to !== undefined) inactive.delete(to);
		useSidePanel.setState(
			saved?.panel ?? {
				...emptyPanel,
				// Only explicit reopen offers survive reload. Never select a PTY by matching cwd.
				detached: restoreTerminals(to).map((terminal) => ({
					key: `pty:${terminal.getState().terminalId}`,
					slot: "terminal",
					terminal,
				})),
			},
		);
		useGitWorkspace.setState({ byCwd: saved?.git ?? {} });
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
			// Only explicit closes, moves or deletes change membership. A file read
			// resolving its path, an fs_changed or agent output must never select a tab.
			for (const old of previous) {
				if (files.some((file) => file.key === old.key)) continue;
				const panel = useSidePanel.getState();
				const page = panel.tabs.find((entry) => entry.fileKey === old.key);
				if (!page) continue;
				const moved = files.find((file) => file.nonce === old.nonce);
				if (moved) {
					useSidePanel.setState({
						tabs: panel.tabs.map((entry) => (entry === page ? { ...entry, fileKey: moved.key } : entry)),
					});
				} else panel.closeTab(page.key);
			}
			if (previous.length && !files.length) {
				const { mainViews } = useSidePanel.getState();
				const page = currentPage(mainViews, undefined, cwd);
				if (page?.tab === "files") useSidePanel.setState({ mainViews: popPage(mainViews, page) });
			}
			pruneDrafts(cwd, new Set(files.flatMap((file) => (file.resolved ? [file.resolved] : []))));
		}
	});
	const stopSlots = useSlots.subscribe((next, prev) => {
		const slots = next.entries["sidePanel.tab"];
		const old = prev.entries["sidePanel.tab"];
		if (old === slots) return;
		const removed = new Set(old.filter((tab) => tab.main && !slots.includes(tab)).map((tab) => tab.id));
		if (removed.size)
			for (const { panel } of inactive.values())
				panel.mainViews = panel.mainViews.filter((page) => !removed.has(page.tab));
	});
	const commands = [
		stopSlots,
		watchInteractionDrafts(),
		watchComposer(),
		watchFileNavigation(),
		gitHistory.watch(),
		openTerminal.watch(),
	];
	return () => {
		for (const stop of commands) stop();
		stopEnvironment();
		stopFiles();
	};
}
