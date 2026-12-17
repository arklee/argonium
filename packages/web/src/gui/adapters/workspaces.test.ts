import { type AgentClient, AgentClientError, type EnvironmentInfo } from "@argonium/shared";
import { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as app from "@/stores/app";
import {
	createDraft,
	discardDraft,
	draftKey,
	getDraft,
	getEditorState,
	getScrollTop,
	hasUnsavedDrafts,
	patchDraft,
	saveDraft,
	setScrollTop,
	storeEditorState,
	useEditorDrafts,
} from "@/stores/editor-drafts";
import { fileWorkspace, useFileWorkspace } from "@/stores/file-workspace";
import { useGitWorkspace } from "@/stores/git-workspace";
import { addComment, useReviewComments } from "@/stores/review-comments";
import { useSidePanel } from "@/stores/side-panel";
import { terminalLaunch } from "@/stores/terminal-workspace";
import { moveWorkspacePath, removeWorkspacePath, watchWorkspaces } from "./workspaces";

const cwd = "/repo";
const path = "/repo/file.md";
const panel = () => fileWorkspace(useFileWorkspace.getState(), cwd);

function connect(id: string) {
	const environment = { id } as EnvironmentInfo;
	app.useApp.setState({ environment, connection: { status: "connected", environment, capabilities: ["fs.write"] } });
}

function edit(text: string) {
	useFileWorkspace.getState().openFile(cwd, { target: path, resolved: path, preview: false });
	const key = draftKey(cwd, path);
	const state = EditorState.create({ doc: "original" });
	const base = { size: 8, modifiedAt: 123 };
	createDraft(key, { path, base, baseDoc: state.doc, eol: "lf", readOnly: false }, state);
	storeEditorState(key, state.update({ changes: { from: 0, to: 8, insert: text }, selection: { anchor: 2 } }).state);
	return key;
}

beforeEach(() => {
	const stop = watchWorkspaces();
	connect("a");
	return stop;
});

afterEach(() => {
	vi.restoreAllMocks();
	for (const key of Object.keys(useEditorDrafts.getState().drafts)) discardDraft(key);
	app.useApp.setState(app.useApp.getInitialState(), true);
	useSidePanel.setState(useSidePanel.getInitialState(), true);
	useFileWorkspace.setState(useFileWorkspace.getInitialState(), true);
	useGitWorkspace.setState(useGitWorkspace.getInitialState(), true);

	useReviewComments.setState(useReviewComments.getInitialState(), true);
});

it("isolates identical paths, comments and pending edits by environment across connection changes", async () => {
	const a = edit("first");
	patchDraft(a, { conflict: { text: "disk" } });
	setScrollTop(a, 80);
	const id = addComment({ source: "file", draftKey: a, cwd, path, startLine: 1, endLine: 1, snippet: "first" });
	useReviewComments.setState({ editingText: "unsent" });
	const first = panel();
	app.useApp.setState({ connection: { status: "disconnected", reason: "retry" } });
	connect("a");
	expect(panel()).toBe(first);
	app.useApp.getState().disconnect();
	expect(panel().files).toEqual([]);
	expect(hasUnsavedDrafts()).toBe(true);
	connect("b");
	expect(panel().files).toEqual([]);
	expect(useReviewComments.getState().comments).toEqual([]);
	const b = edit("second");
	expect(b).not.toBe(a);
	expect(getScrollTop(b)).toBeUndefined();
	expect(getDraft(b)?.conflict).toBeUndefined();
	const client = vi.spyOn(app, "getClient");
	expect(await saveDraft(a, { force: true })).toEqual({ ok: false, reason: "error" });
	expect(client).not.toHaveBeenCalled();
	connect("a");
	expect(panel()).toBe(first);
	expect(getDraft(a)).toMatchObject({ dirty: true, conflict: { text: "disk" } });
	expect(getEditorState(a)?.doc.toString()).toBe("first");
	expect(getEditorState(a)?.selection.main.head).toBe(2);
	expect(getScrollTop(a)).toBe(80);
	expect(useReviewComments.getState()).toMatchObject({ editing: id, editingText: "unsent" });
	useFileWorkspace.getState().closeFile(cwd, first.active!);
	expect(getDraft(a)).toBeUndefined();
	connect("b");
	expect(getEditorState(b)?.doc.toString()).toBe("second");
});

it("isolates feature state by environment, restores it after reconnect, and follows moves and deletions", () => {
	const git = () => useGitWorkspace.getState().byCwd[cwd];
	const terminal = () => useSidePanel.getState().tabs[0]?.terminal?.getState().terminalId;
	const start = (id: string) => {
		const launch = terminalLaunch(1);
		launch.ready(id, "zsh");
		useSidePanel.getState().selectTab({ key: id, slot: "terminal", terminal: launch });
	};
	start("local");
	const shell = useSidePanel.getState();
	const draft = edit("first");
	useFileWorkspace.getState().setExpanded(cwd, cwd, true);

	useGitWorkspace.getState().setGitCollapsed(cwd, cwd, true);
	useGitWorkspace.getState().openFileHistory(cwd, path, { repoRoot: cwd, repoPath: "file.md" });
	expect(useSidePanel.getState()).toBe(shell);
	connect("b");
	expect(panel().expanded).toEqual([]);
	expect(git()).toBeUndefined();
	expect(terminal()).toBeUndefined();
	start("remote");
	useGitWorkspace.getState().openFileHistory(cwd, path);
	useFileWorkspace.getState().openFile(cwd, { target: "other" });
	connect("a");
	connect("a");
	expect(terminal()).toBe("local");
	expect(panel().expanded).toEqual([cwd]);
	expect(getDraft(draft)?.dirty).toBe(true);
	expect(git()).toMatchObject({ gitCollapsed: [cwd], fileHistory: { path, repoRoot: cwd } });
	const moved = "/repo/new/file.md";
	moveWorkspacePath(cwd, path, moved);
	expect(git()?.fileHistory?.path).toBe(moved);
	expect(panel().files[0]?.resolved).toBe(moved);
	removeWorkspacePath(cwd, "/repo/new");
	expect(git()?.fileHistory).toBeUndefined();
	expect(panel().files).toEqual([]);
	connect("b");
	expect(terminal()).toBe("remote");
	expect(git()?.fileHistory?.path).toBe(path);
	expect(panel().files[0]?.target).toBe("other");
});

it.each(["connecting", "disconnected"] as const)(
	"never queues a write while %s and keeps the dirty buffer",
	async (status) => {
		const key = edit("local draft");
		app.useApp.setState({ connection: status === "connecting" ? { status, attempt: 1 } : { status, reason: "retry" } });
		const client = vi.spyOn(app, "getClient");
		for (const force of [false, true])
			expect(await saveDraft(key, { force })).toEqual({ ok: false, reason: "offline" });
		expect(client).not.toHaveBeenCalled();
		connect("a");
		expect(getDraft(key)).toMatchObject({ dirty: true, saving: false });
		expect(getEditorState(key)?.doc.toString()).toBe("local draft");
	},
);

it("reports an interrupted write as offline, leaving the draft available for a manual retry", async () => {
	const key = edit("unsaved");
	const request = vi.fn(async () => {
		app.useApp.setState({ connection: { status: "disconnected", reason: "retry" } });
		throw new AgentClientError({ code: "disconnected", message: "Connection lost" });
	});
	vi.spyOn(app, "getClient").mockReturnValue({ request } as unknown as AgentClient);
	expect(await saveDraft(key)).toEqual({ ok: false, reason: "offline" });
	connect("a");
	expect(request).toHaveBeenCalledTimes(1);
	expect(getDraft(key)).toMatchObject({ saving: false, dirty: true });
	expect(getEditorState(key)?.doc.toString()).toBe("unsaved");
});

it("a late write cannot reset the replacement buffer when a rename frees its path", async () => {
	const key = edit("pending");
	const request = vi.fn(async () => ({ modifiedAt: 234, size: 7 }));
	vi.spyOn(app, "getClient").mockReturnValue({ request } as unknown as AgentClient);
	const saving = saveDraft(key);
	expect(request).toHaveBeenCalledWith("fs.writeFile", expect.objectContaining({ path, text: "pending" }));
	moveWorkspacePath(cwd, path, "/repo/moved.md");
	expect(getDraft(draftKey(cwd, "/repo/moved.md"))).toMatchObject({ saving: false, dirty: true });
	expect(edit("replacement")).toBe(key);
	expect(await saving).toEqual({ ok: false, reason: "stale" });
	expect(getDraft(key)?.baseDoc.toString()).toBe("original");
	expect(getEditorState(key)?.doc.toString()).toBe("replacement");
});

it("moves a draft before pruning and retains it until the last alias closes, without a mounted editor", () => {
	const before = edit("draft");
	const moved = "/repo/new.md";
	moveWorkspacePath(cwd, path, moved);
	const after = draftKey(cwd, moved);
	expect(getDraft(before)).toBeUndefined();
	expect(getEditorState(after)?.doc.toString()).toBe("draft");
	const store = useFileWorkspace.getState();
	store.openFile(cwd, { target: "new.md:1", resolved: moved });
	store.closeFile(cwd, panel().active!);
	expect(getDraft(after)?.dirty).toBe(true);
	removeWorkspacePath(cwd, moved);
	expect(getEditorState(after)).toBeUndefined();
	expect(hasUnsavedDrafts()).toBe(false);
});

it("keeps tabs, visibility, scroll and unsaved buffers local to each session in the same directory", () => {
	const active = (id: string) => app.useApp.setState({ activeSessionId: id });
	active("s1");
	const first = edit("draft A");
	setScrollTop(first, 81);
	const panelA = useSidePanel.getState();
	panelA.selectTab({ key: "file-a", slot: "files", fileKey: panel().files[0]!.key });
	panelA.show("git");
	panelA.moveTab("git", "file-a");
	panelA.setOpen(false);
	const before = useSidePanel.getState().tabs;
	active("s2");
	expect(useSidePanel.getState()).toMatchObject({ open: false, selected: undefined, tabs: [] });
	expect(panel().files).toHaveLength(0);
	const second = edit("draft B");
	expect(second).not.toBe(first);
	expect(getScrollTop(second)).toBeUndefined();
	useSidePanel.getState().show("tree");
	active("s1");
	expect(useSidePanel.getState()).toMatchObject({ open: false, selected: "git", tabs: before });
	expect(getScrollTop(draftKey(cwd, path))).toBe(81);
	expect(getEditorState(draftKey(cwd, path))?.doc.toString()).toBe("draft A");
	active("s2");
	expect(useSidePanel.getState()).toMatchObject({ open: true, selected: "tree", tabs: [{ key: "tree" }] });
	expect(getEditorState(draftKey(cwd, path))?.doc.toString()).toBe("draft B");
});
