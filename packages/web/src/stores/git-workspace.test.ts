import { beforeEach, expect, it } from "vitest";
import { useGitWorkspace } from "./git-workspace";

const git = useGitWorkspace.getState();
const workspace = (cwd = "/repo") => useGitWorkspace.getState().byCwd[cwd];

beforeEach(() => {
	useGitWorkspace.setState({ byCwd: {} });
});

it("keeps collapsed repositories and the selected history per workspace", () => {
	git.setGitCollapsed("/repo", "/repo", true);
	git.setGitCollapsed("/repo", "/repo/nested", true);
	git.setGitCollapsed("/repo", "/repo", true);
	expect(workspace()?.gitCollapsed).toEqual(["/repo", "/repo/nested"]);
	git.setGitCollapsed("/repo", "/repo", false);
	git.openFileHistory("/repo", "/repo/a");
	git.openFileHistory("/other", "/other/b");
	expect(workspace()?.gitCollapsed).toEqual(["/repo/nested"]);
	expect(workspace("/other")?.gitCollapsed).toEqual([]);
	const first = workspace()?.fileHistory;
	git.openFileHistory("/repo", "/repo/a");
	expect(workspace()?.fileHistory?.nonce).not.toBe(first?.nonce);
	git.clearFileHistory("/repo");
	expect(workspace()?.fileHistory).toBeUndefined();
	expect(workspace("/other")?.fileHistory?.path).toBe("/other/b");
});

it("re-resolves history after moving a file across repository boundaries", () => {
	const hints = { repoRoot: "/repo", repoPath: "src/a" };
	git.openFileHistory("/repo", "/repo/src/a", hints);
	const first = workspace()?.fileHistory;
	expect(first).toMatchObject(hints);
	git.pathMoved("/repo", "/repo/src/a", "/repo/nested/b");
	const moved = workspace()?.fileHistory;
	expect(moved?.path).toBe("/repo/nested/b");
	expect(moved?.nonce).not.toBe(first?.nonce);
	expect(moved?.repoRoot).toBeUndefined();
	expect(moved?.repoPath).toBeUndefined();
	git.pathRemoved("/repo", "/repo/nested/b");
	expect(workspace()?.fileHistory).toBeUndefined();
});

it("follows directory moves and removals without touching siblings or other workspaces", () => {
	const cwd = "C:\\code";
	const root = "C:\\code\\app";
	const moved = "C:\\code\\new";
	const sibling = "C:\\code\\app2";
	const file = "C:\\code\\app\\a";
	git.setGitCollapsed(cwd, root, true);
	git.setGitCollapsed(cwd, sibling, true);
	git.openFileHistory(cwd, file);
	git.openFileHistory(root, file);
	const before = workspace(cwd);
	git.pathRemoved(cwd, "C:\\code\\ap");
	git.pathMoved(cwd, "C:\\code\\ap", moved);
	expect(workspace(cwd)).toBe(before);
	git.pathMoved(cwd, root, moved);
	expect(workspace(cwd)?.gitCollapsed).toEqual([moved, sibling]);
	expect(workspace(cwd)?.fileHistory?.path).toBe("C:\\code\\new\\a");
	expect(workspace(cwd)?.fileHistory?.nonce).not.toBe(before?.fileHistory?.nonce);
	git.pathRemoved(cwd, moved);
	expect(workspace(cwd)?.fileHistory).toBeUndefined();
	expect(workspace(cwd)?.gitCollapsed).toEqual([sibling]);
	expect(workspace(root)?.fileHistory?.path).toBe(file);
});
