import type { FileDiff } from "@argonium/shared";
import { useMemo } from "react";
import { currentPage, type MainHistory } from "@/gui/runtime/navigation";
import type { TurnChange } from "@/lib/transcript/build";
import { useApp } from "@/stores/app";
import { fileWorkspace, useFileWorkspace } from "@/stores/file-workspace";
import { type ReviewFocus, useSidePanel } from "@/stores/side-panel";
import { bindWorkspaceCommand, type WorkspaceBinding, type WorkspaceCommands } from "./workspace-command";

/** Web-only UI3 contract. A resolution base is not a workspace selector. */
export type FileLocation =
	| { target: string; relativeTo?: string; literal?: boolean; diffs?: FileDiff[]; view?: "file" | "changes" }
	| { path: string; commentId: string }
	| { turnId: string; changes: readonly TurnChange[]; path?: string; relativeTo?: string; focus?: ReviewFocus };

export type FileNavigation = WorkspaceBinding<FileLocation>;

export const {
	get: getFileNavigation,
	useCommand: useFileNavigation,
	watch: watchFileNavigation,
} = bindWorkspaceCommand("files", "files.open", 1);

export function editorInMain(state: { mainViews: MainHistory }, cwd: string, sessionId: string | undefined) {
	return currentPage(state.mainViews, sessionId, cwd)?.tab === "files";
}

export function canExpandEditor(cwd: string) {
	return fileWorkspace(useFileWorkspace.getState(), cwd).files.length > 0;
}

export const fileNavigationService: NonNullable<WorkspaceCommands["files.open"]> = {
	major: 1,
	run({ cwd }, location) {
		const panel = useSidePanel.getState();
		if ("turnId" in location) {
			if (location.changes.length)
				panel.selectTab({
					key: `turn:${location.turnId}`,
					slot: "files",
					changes: {
						files: location.changes,
						cwd: location.relativeTo ?? cwd,
						path: location.path,
						focus: location.focus,
					},
				});
			return;
		}
		const store = useFileWorkspace.getState();
		if ("commentId" in location) {
			const tab = fileWorkspace(store, cwd).files.find((f) => f.resolved === location.path);
			store.openFile(cwd, {
				...(tab ?? { target: location.path, cwd, literal: true }),
				view: "file",
				preview: false,
				commentId: location.commentId,
			});
		} else {
			const { target, relativeTo, literal, diffs, view } = location;
			store.openFile(cwd, { target, cwd: relativeTo ?? cwd, literal, diffs, view });
		}
		const { active: fileKey, files } = fileWorkspace(useFileWorkspace.getState(), cwd);
		const file = files.find((f) => f.key === fileKey);
		if (!file) return;
		const page = panel.tabs.find((tab) => tab.fileKey === fileKey) ?? {
			key: `file:${file.nonce}`,
			slot: "files",
			fileKey,
		};
		if (!editorInMain(panel, cwd, useApp.getState().activeSessionId)) panel.selectTab(page);
		else if (!panel.tabs.includes(page)) useSidePanel.setState({ tabs: [...panel.tabs, page] });
	},
};

/** Private Quick Open projection; the navigation handle itself grants no file or history access. */
export function useRecentFiles({ cwd }: FileNavigation) {
	const tabs = useFileWorkspace((s) => fileWorkspace(s, cwd).files);
	return useMemo(
		() =>
			tabs.map((file) => ({
				path: file.resolved ?? file.target,
				target: file.target,
				literal: file.literal,
				relativeTo: file.cwd,
			})),
		[tabs],
	);
}
