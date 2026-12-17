import { type AgentClient, createEmptySessionState, type EnvironmentInfo } from "@argonium/shared";
import { FileText } from "lucide-react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openWorkspaceFile } from "@/lib/git-file";
import { terminalFileLinks } from "@/lib/terminal-links";
import { registerSlot, type SlotEntry, useSlots } from "@/slots/registry";
import * as app from "@/stores/app";
import { fileWorkspace, useFileWorkspace } from "@/stores/file-workspace";
import { closeQuickOpen, findFiles, showQuickOpen, useQuickOpenRequest } from "@/stores/quick-open";
import { useSidePanel } from "@/stores/side-panel";
import { fileNavigationService, getFileNavigation, watchFileNavigation } from "./file-navigation";

const cwd = "/repo";
const a = createEmptySessionState({ sessionId: "a", cwd });
const b = createEmptySessionState({ sessionId: "b", cwd });
const environment = { id: "local" } as EnvironmentInfo;
const connection = { status: "connected" as const, environment, capabilities: ["fs.findFiles"] };
const entry: SlotEntry<"sidePanel.tab"> = {
	id: "files",
	icon: FileText,
	component: () => null,
	title: () => "Files",
	commands: { "files.open": { ...fileNavigationService } },
};
const panel = () => fileWorkspace(useFileWorkspace.getState(), cwd);

beforeEach(() => {
	app.useApp.setState({ connection, environment, activeSessionId: "a", sessionStates: { a, b } });
	return watchFileNavigation();
});

afterEach(() => {
	vi.restoreAllMocks();
	closeQuickOpen();
	useSlots.setState(useSlots.getInitialState(), true);
	app.useApp.setState(app.useApp.getInitialState(), true);
	useSidePanel.setState(useSidePanel.getInitialState(), true);
	useFileWorkspace.setState(useFileWorkspace.getInitialState(), true);
});

it("keeps the display workspace separate from a Git or Markdown resolution base and reuses a comment's tab", () => {
	registerSlot("sidePanel.tab", entry);
	const files = getFileNavigation()!;
	const diffs = [{ path: "a.md", diff: "-old\n+new" }];
	const location = { target: "a.md#L10-L12", relativeTo: "/other", diffs, view: "changes" as const };
	expect(files.open(location)).toBe(true);
	const tab = panel().files[0]!;
	expect(tab).toMatchObject({ target: location.target, cwd: "/other", diffs, view: "changes" });
	expect(useFileWorkspace.getState().byCwd["/other"]).toBeUndefined();
	expect(useSidePanel.getState()).toMatchObject({ open: true, tab: "files" });
	useFileWorkspace.getState().setResolved(cwd, tab.key, "/other/a.md");
	files.open({ path: "/other/a.md", commentId: "note" });
	expect(panel().files).toMatchObject([{ key: tab.key, diffs, view: "file", preview: false, commentId: "note" }]);
	files.open(location);
	expect(panel().files[0]?.commentId).toBeUndefined();
	files.open({ target: "/repo/name:42", literal: true });
	expect(panel().files[1]).toMatchObject({ literal: true, cwd });
});

it("matches by id and major, but revokes by registration even on identical reload or delayed disposal", () => {
	expect(showQuickOpen()).toBe(false);
	for (const commands of [
		{ "git.history": { major: 1, run() {} } },
		{ "files.open": { ...fileNavigationService, major: 2 } },
		undefined,
	]) {
		registerSlot("sidePanel.tab", { ...entry, commands });
		expect(getFileNavigation()).toBeUndefined();
	}
	const dispose = registerSlot("sidePanel.tab", entry);
	const old = getFileNavigation()!;
	expect(useQuickOpenRequest.getState().target).toBeUndefined();
	expect(showQuickOpen(old)).toBe(true);
	const remove = registerSlot("sidePanel.tab", { ...entry });
	const current = getFileNavigation()!;
	dispose();
	expect(getFileNavigation()).toBe(current);
	expect(old.signal.aborted).toBe(true);
	expect(useQuickOpenRequest.getState().target).toBeUndefined();
	expect(showQuickOpen(old)).toBe(false);
	expect(old.open({ target: "stale" })).toBe(false);
	remove();
	expect(getFileNavigation()).toBeUndefined();
	registerSlot("sidePanel.tab", entry);
	expect(current.open({ target: "stale" })).toBe(false);
	expect(panel().files).toEqual([]);
});

it("follows tab availability and keeps navigation independent of the optional search capability", () => {
	registerSlot("sidePanel.tab", { ...entry, owner: { extension: "example" } });
	app.useApp.setState({ connection: { ...connection, capabilities: [] } });
	const files = getFileNavigation()!;
	expect(showQuickOpen()).toBe(false);
	expect(files.open({ target: "one" })).toBe(true);
	app.useApp.setState({ sessionStates: { a: { ...a, loadedExtensions: [] } } });
	expect(getFileNavigation()).toBeUndefined();
	expect(files.signal.aborted).toBe(true);
});

it("keeps one handle through updates but never revives a previous workspace, session, environment or connection", () => {
	registerSlot("sidePanel.tab", entry);
	const first = getFileNavigation()!;
	app.useApp.setState({ sessionStates: { a: { ...a, status: "running" }, b } });
	expect(getFileNavigation()).toBe(first);
	for (const change of [
		{ activeSessionId: "b" },
		{ sessionStates: { a: { ...a, cwd: "/other" } } },
		{ unloadedSessions: { a: true as const } },
		{ environment: { ...environment, id: "remote" } },
		{ connection: { ...connection } },
		{ connection: undefined },
	]) {
		const files = getFileNavigation()!;
		const before = app.useApp.getState();
		app.useApp.setState(change);
		app.useApp.setState(before, true);
		expect(files.signal.aborted).toBe(true);
		expect(files.open({ target: "stale" })).toBe(false);
	}
	expect(panel().files).toEqual([]);
});

it("does not retarget a Git history probe or an already recognised terminal path on session change", async () => {
	registerSlot("sidePanel.tab", entry);
	const files = getFileNavigation()!;
	const request = vi.fn(async () => ({}));
	vi.spyOn(app, "getClient").mockReturnValue({ request, connection } as unknown as AgentClient);
	const pending = openWorkspaceFile(files, "/other", "src/one.ts", true);
	expect(request).toHaveBeenCalledWith("fs.readFile", { cwd: "/other", target: "src/one.ts" });
	const line = "at src/one.ts:12:3";
	const link = terminalFileLinks(line, 7, files)![0]!;
	expect(link).toMatchObject({
		text: "src/one.ts:12:3",
		range: { start: { x: 4, y: 7 }, end: { x: line.length, y: 7 } },
	});
	app.useApp.setState({ activeSessionId: "b" });
	await pending;
	link.activate();
	expect(panel().files).toEqual([]);
	const current = getFileNavigation()!;
	terminalFileLinks(line, 7, current)![0]!.activate();
	await openWorkspaceFile(current, "/other", "src/one.ts", true);
	expect(panel().files).toMatchObject([
		{ target: link.text, cwd },
		{ target: "src/one.ts", cwd: "/other" },
	]);
});

it("drops a late search and cancels the command even if the same session is selected again immediately", async () => {
	registerSlot("sidePanel.tab", entry);
	let finish!: () => void;
	const request = vi.fn(
		() =>
			new Promise((resolve) => {
				finish = () => resolve({ files: [{ path: "/repo/a" }] });
			}),
	);
	vi.spyOn(app, "getClient").mockReturnValue({ request, connection } as unknown as AgentClient);
	expect(showQuickOpen()).toBe(true);
	const first = useQuickOpenRequest.getState();
	expect(showQuickOpen()).toBe(true);
	expect(useQuickOpenRequest.getState()).toBe(first);
	const files = useQuickOpenRequest.getState().target!;
	const pending = findFiles(files, "a");
	expect(request).toHaveBeenCalledWith("fs.findFiles", { root: cwd, query: "a", limit: 50 });
	app.useApp.setState({ activeSessionId: "b" });
	app.useApp.setState({ activeSessionId: "a" });
	finish();
	expect(await pending).toEqual([]);
	expect(useQuickOpenRequest.getState().target).toBeUndefined();
	expect(await findFiles(files, "next")).toEqual([]);
	expect(request).toHaveBeenCalledTimes(1);
});

it("opens only on request, reuses the file or turn, and rejects a stale click after A → B → A", () => {
	registerSlot("sidePanel.tab", entry);
	const files = getFileNavigation()!;
	const changes = [
		{ path: "a.md", diff: "+1 fresh" },
		{ path: "b.md", diff: "-1 old" },
	];
	const before = useSidePanel.getState();
	for (const status of ["running", "idle"] as const) {
		app.useApp.setState({ sessionStates: { a: { ...a, status, queue: { steering: ["pending"], followUp: [] } }, b } });
		expect(useSidePanel.getState()).toBe(before);
	}
	files.open({ target: "a.md#L1" });
	files.open({ target: "/repo/a.md:2" });
	expect(panel().files).toHaveLength(1);
	expect(panel().files[0]?.target).toBe("/repo/a.md:2");
	files.open({ turnId: "one", changes });
	files.open({ turnId: "one", changes, path: "b.md" });
	const opened = useSidePanel.getState();
	expect(opened.tabs).toHaveLength(2);
	expect(opened.tabs[1]?.changes).toMatchObject({ files: changes, path: "b.md" });
	app.useApp.setState({ activeSessionId: "b" });
	app.useApp.setState({ activeSessionId: "a" });
	expect(files.open({ turnId: "two", changes })).toBe(false);
	expect(useSidePanel.getState()).toBe(opened);
});
