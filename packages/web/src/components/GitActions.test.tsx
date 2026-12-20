import type { AgentClient, GitStatus } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { useGitWorkspace } from "@/stores/git-workspace";
import { CommitDock, gitWriteAvailable, StageButton, useGitWrites } from "./GitActions";

const app = vi.hoisted(() => ({
	connection: { status: "connected", capabilities: ["git", "git.write"] },
	sessionStates: { session: { cwd: "/repo", projectTrust: { status: "not_required" } } },
	activeSessionId: "session",
	syncingSessions: {},
}));
vi.mock("@/stores/app", () => ({
	useApp: Object.assign((select: (s: typeof app) => unknown) => select(app), { getState: () => app }),
}));
vi.mock("@/stores/git-workspace", async (original) => {
	const { useGitWorkspace: store } = await original<typeof import("@/stores/git-workspace")>();
	const select = (selector: (state: ReturnType<typeof store.getState>) => unknown) => selector(store.getState());
	return { useGitWorkspace: Object.assign(select, store) };
});

const status: GitStatus = {
	root: "/repo",
	branch: "feature",
	revision: "reviewed",
	files: [
		{ path: "a", staged: "added", unstaged: "modified" },
		{ path: "other", untracked: true },
	],
};
const request = vi.fn();
const client = { connection: app.connection, request } as unknown as AgentClient;
function Controls({ snapshot = status }: { snapshot?: GitStatus }) {
	const writes = useGitWrites("/repo", client, vi.fn());
	const actions = writes.actions(snapshot);
	if (!actions) return null;
	return (
		<>
			<StageButton actions={actions} staged={false} paths={["other"]} />
			<CommitDock cwd="/repo" actions={actions} status={snapshot} />
		</>
	);
}

beforeEach(async () => {
	await setLanguagePreference("zh-CN");
	app.connection.capabilities = ["git", "git.write"];
	app.sessionStates.session.projectTrust.status = "not_required";
	useGitWorkspace.setState({ byCwd: {} });
	request.mockReset();
});

it("keeps old gateways and untrusted projects read-only", () => {
	app.connection.capabilities = ["git"];
	expect(renderToStaticMarkup(<Controls />)).toBe("");
	app.connection.capabilities.push("git.write");
	app.sessionStates.session.projectTrust.status = "untrusted";
	expect(renderToStaticMarkup(<Controls />)).toBe("");
});

it("never offers writes on incomplete, detached, conflicted, submodule or in-progress status", () => {
	for (const overrides of [
		{ revision: undefined },
		{ branch: undefined },
		{ truncated: true },
		{ operation: "rebase" as const },
		{ files: [{ path: "a", conflicted: true }] },
		{ files: [{ path: "a", submodule: true }] },
	])
		expect(gitWriteAvailable({ ...status, ...overrides })).toBe(false);
});

it("shows the staged count, preserves drafts per repository and branch, and never implicitly stages", () => {
	const key = JSON.stringify([status.root, status.branch]);
	const draft = useGitWorkspace.getState().setCommitDraft;
	draft("/repo", key, "message for feature");
	const html = renderToStaticMarkup(<Controls />);
	expect(html).toContain("提交已暂存 · 1");
	expect(html).toContain("message for feature");
	expect(html).toContain('aria-label="暂存: other"');
	for (const different of [{ branch: "main" }, { root: "/repo/sub" }]) {
		expect(renderToStaticMarkup(<Controls snapshot={{ ...status, ...different }} />)).not.toContain(
			"message for feature",
		);
	}
	const unstaged = renderToStaticMarkup(
		<Controls snapshot={{ ...status, files: [{ path: "other", untracked: true }] }} />,
	);
	expect(unstaged).toContain("请先暂存文件");
	expect(unstaged).toContain("disabled");
	expect(request).not.toHaveBeenCalled();
});
