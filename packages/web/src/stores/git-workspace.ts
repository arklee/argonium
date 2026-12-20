import { createWorkspaceStore, under } from "./workspace";

interface GitWorkspace {
	gitCollapsed: string[];
	commitDrafts?: Record<string, string>;
	fileHistory?: { path: string; repoRoot?: string; repoPath?: string; nonce: number };
}

interface GitActions {
	setCommitDraft(cwd: string, key: string, message: string): void;
	setGitCollapsed(cwd: string, repoRoot: string, collapsed: boolean): void;
	openFileHistory(cwd: string, path: string, options?: { repoRoot?: string; repoPath?: string }): void;
	clearFileHistory(cwd: string): void;
	pathMoved(cwd: string, from: string, to: string): void;
	pathRemoved(cwd: string, path: string): void;
}

let nonce = 0;

export const useGitWorkspace = createWorkspaceStore<GitWorkspace, GitActions>({ gitCollapsed: [] }, (patch) => ({
	setCommitDraft(cwd, key, message) {
		patch(cwd, ({ commitDrafts }) => {
			const next = { ...commitDrafts };
			if (message) next[key] = message;
			else delete next[key];
			return { commitDrafts: next };
		});
	},
	setGitCollapsed(cwd, repoRoot, collapsed) {
		patch(cwd, ({ gitCollapsed }) => {
			if (gitCollapsed.includes(repoRoot) === collapsed) return {};
			return {
				gitCollapsed: collapsed ? [...gitCollapsed, repoRoot] : gitCollapsed.filter((root) => root !== repoRoot),
			};
		});
	},
	openFileHistory(cwd, path, options) {
		patch(cwd, () => ({ fileHistory: { path, ...options, nonce: ++nonce } }));
	},
	clearFileHistory(cwd) {
		patch(cwd, () => ({ fileHistory: undefined }));
	},
	pathMoved(cwd, from, to) {
		const move = (path: string) => (under(path, from) ? to + path.slice(from.length) : path);
		patch(cwd, ({ gitCollapsed, fileHistory }) => {
			const next: Partial<GitWorkspace> = {};
			if (gitCollapsed.some((root) => under(root, from))) next.gitCollapsed = [...new Set(gitCollapsed.map(move))];
			// Even a move within the old root can cross into a nested repository. Resolve both hints again.
			if (fileHistory && under(fileHistory.path, from))
				next.fileHistory = { path: move(fileHistory.path), nonce: ++nonce };
			return next;
		});
	},
	pathRemoved(cwd, path) {
		patch(cwd, ({ gitCollapsed, fileHistory }) => {
			const next: Partial<GitWorkspace> = {};
			if (gitCollapsed.some((root) => under(root, path)))
				next.gitCollapsed = gitCollapsed.filter((root) => !under(root, path));
			if (fileHistory && under(fileHistory.path, path)) next.fileHistory = undefined;
			return next;
		});
	},
}));
