import { Activity } from "lucide-react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { canExpandEditor, editorInMain } from "@/gui/adapters/file-navigation";
import { watchWorkspaces } from "@/gui/adapters/workspaces";
import { currentPage } from "@/gui/runtime/navigation";
import { registerSlot, useSlots } from "@/slots/registry";
import { useApp } from "./app";
import { fileWorkspace, useFileWorkspace } from "./file-workspace";
import { useSidePanel } from "./side-panel";

const cwd = "/repo";
const tab = {
	id: "test",
	icon: Activity,
	title: () => "Test",
	component: () => null,
	main: { scope: "session" as const, component: () => null },
};
const editor = {
	...tab,
	id: "files",
	main: { scope: "workspace" as const, canExpand: canExpandEditor, component: () => null },
};
const pageFor = (id: string) => currentPage(useSidePanel.getState().mainViews, id);
let overlay = false;

beforeEach(() => {
	overlay = false;
	useSidePanel.setState(useSidePanel.getInitialState(), true);
	useFileWorkspace.setState(useFileWorkspace.getInitialState(), true);
	const stop = watchWorkspaces();
	const unbind = useSidePanel.getState().bindHost({
		activeSession: () => {
			const sessionId = useApp.getState().activeSessionId;
			return sessionId ? { sessionId, cwd } : undefined;
		},
		coversMain: () => overlay,
	});
	return () => {
		unbind();
		stop();
	};
});
afterEach(() => {
	useSlots.setState(useSlots.getInitialState(), true);
	useApp.setState(useApp.getInitialState(), true);
});

function files() {
	return fileWorkspace(useFileWorkspace.getState(), cwd).files;
}

it("returns to the workspace editor after a session page, and collapses when the last tab closes", () => {
	useApp.setState({ activeSessionId: "sess-1" });
	const store = useSidePanel.getState();
	useFileWorkspace.getState().openFile(cwd, { target: "src/a.ts", cwd });
	const key = files()[0]!.key;

	registerSlot("sidePanel.tab", tab);
	registerSlot("sidePanel.tab", editor);
	store.expandTab("sess-1", "files");
	store.expandTab("sess-1", tab.id);
	expect(editorInMain(useSidePanel.getState(), cwd, "sess-1")).toBe(false);
	expect(editorInMain(useSidePanel.getState(), cwd, "sess-2")).toBe(true);
	store.leaveMain(pageFor("sess-1")!);
	expect(editorInMain(useSidePanel.getState(), cwd, "sess-1")).toBe(true);
	store.expandTab("sess-1", tab.id);
	store.expandTab("sess-1", "files");
	expect(currentPage(useSidePanel.getState().mainViews, "sess-1")).toBeUndefined();
	useFileWorkspace.getState().closeFile(cwd, key);
	expect(useSidePanel.getState().mainViews).toEqual([]);
});

it("keeps workspace selection on eviction but removes a deleted editor beneath a session page", () => {
	const store = useSidePanel.getState();
	useApp.setState({ activeSessionId: "a" });
	registerSlot("sidePanel.tab", editor);
	registerSlot("sidePanel.tab", tab);
	store.expandTab("a", "files");
	expect(useSidePanel.getState().mainViews).toEqual([]);
	useFileWorkspace.getState().openFile(cwd, { target: "/repo/one.md" });
	useFileWorkspace.getState().openFile(cwd, { target: "/repo/two.md" });
	const [one, two] = files();
	useFileWorkspace.getState().setFileView(cwd, two!.key, { preview: false, view: "file" });
	useFileWorkspace.getState().reorderFile(cwd, two!.key, one!.key);
	store.expandTab("a", "files");
	store.expandTab("a", tab.id);
	store.forgetViews("a");
	expect(editorInMain(useSidePanel.getState(), cwd, "b")).toBe(true);
	expect(editorInMain(useSidePanel.getState(), "/elsewhere", "b")).toBe(false);
	expect(fileWorkspace(useFileWorkspace.getState(), cwd)).toMatchObject({
		active: two!.key,
		files: [{ key: two!.key, preview: false, view: "file" }, one],
	});
	store.expandTab("a", tab.id);
	useFileWorkspace.getState().pathRemoved(cwd, cwd);
	expect(pageFor("a")?.tab).toBe(tab.id);
	store.leaveMain(pageFor("a")!);
	expect(useSidePanel.getState().mainViews).toEqual([]);
});

it("on narrow screens workspace Back reveals chat, Dock reopens Files", () => {
	overlay = true;
	useApp.setState({ activeSessionId: "a" });
	registerSlot("sidePanel.tab", editor);
	const store = useSidePanel.getState();
	store.show("files");
	useFileWorkspace.getState().openFile(cwd, { target: "a.md" });
	store.expandTab("a", "files");
	const page = currentPage(useSidePanel.getState().mainViews, "a", cwd)!;
	expect(page.overlay).toBe(true);
	store.leaveMain(page);
	expect(useSidePanel.getState()).toMatchObject({ open: false, mainViews: [] });
	store.show("files");
	store.expandTab("a", "files");
	expect(store.leaveMain(page, true)).toBe(false);
	store.leaveMain(currentPage(useSidePanel.getState().mainViews, "a", cwd)!, true);
	expect(useSidePanel.getState()).toMatchObject({ open: true, tab: "files", mainViews: [] });
});

it("keeps Back separate from docking and restores a temporarily hidden overlay", () => {
	const store = useSidePanel.getState();
	useApp.setState({ activeSessionId: "a" });
	registerSlot("sidePanel.tab", tab);
	store.show(tab.id);
	store.expandTab("a", tab.id);
	store.setOpen(false);
	store.leaveMain(pageFor("a")!);
	expect(useSidePanel.getState().open).toBe(false);
	store.show(tab.id);
	store.expandTab("a", tab.id);
	store.show("files");
	store.leaveMain(pageFor("a")!, true);
	expect(useSidePanel.getState()).toMatchObject({ open: true, tab: tab.id });
	overlay = true;
	store.expandTab("a", tab.id);
	expect(useSidePanel.getState().open).toBe(false);
	store.leaveMain(pageFor("a")!);
	expect(useSidePanel.getState()).toMatchObject({ open: true, tab: tab.id });
	store.returnToChat("a", cwd);
	expect(useSidePanel.getState().open).toBe(false);
});

it("ignores late host cleanup and rejects navigation after the panel unmounts", () => {
	const store = useSidePanel.getState();
	registerSlot("sidePanel.tab", tab);
	const detachFirst = store.bindHost({ activeSession: () => ({ sessionId: "a", cwd }), coversMain: () => false });
	const detachSecond = store.bindHost({ activeSession: () => ({ sessionId: "b", cwd }), coversMain: () => false });
	detachFirst();
	store.expandTab("b", tab.id);
	const page = pageFor("b")!;
	expect(page).toBeDefined();
	detachSecond();
	expect(store.leaveMain(page, true)).toBe(false);
	store.returnToChat("b", cwd);
	expect(pageFor("b")).toBe(page);
});

it("guards late actions, unregisters every page of the old tab and forgets views on disconnect", () => {
	const store = useSidePanel.getState();
	useApp.setState({ activeSessionId: "a" });
	store.expandTab("a", tab.id);
	expect(pageFor("a")).toBeUndefined();
	const off = registerSlot("sidePanel.tab", tab);
	store.expandTab("b", tab.id);
	expect(pageFor("b")).toBeUndefined();
	store.expandTab("a", tab.id);
	const a = pageFor("a")!;
	useApp.setState({ activeSessionId: "b" });
	store.expandTab("b", tab.id);
	expect(store.leaveMain(a, true)).toBe(false);
	store.returnToChat("a", cwd);
	expect(pageFor("a")).toBeUndefined();
	const b = pageFor("b");
	expect(b).toBeDefined();
	useApp.setState({ activeSessionId: "a" });
	expect(pageFor("a")).toBe(a);
	expect(pageFor("b")).toBeUndefined();
	useApp.setState({ activeSessionId: "b" });
	expect(pageFor("b")).toBe(b);
	registerSlot("sidePanel.tab", { ...tab });
	useApp.setState({ activeSessionId: "a" });
	expect(pageFor("a")).toBeUndefined();
	useApp.setState({ activeSessionId: "b" });
	expect(useSidePanel.getState().mainViews).toEqual([]);
	store.expandTab("b", tab.id);
	off();
	expect(pageFor("b")).toBeDefined();
	useApp.getState().disconnect();
	expect(useSidePanel.getState().mainViews).toEqual([]);
});

it("reuses a single review tab across turns and Git, independently for each session", () => {
	const panel = useSidePanel.getState();
	const turn = (key: string) =>
		panel.selectTab({ key, slot: "files", changes: { cwd, files: [{ path: "a", diff: "+1 text" }] } });
	const review = () => useSidePanel.getState().tabs.find((tab) => tab.review)?.review;
	useApp.setState({ activeSessionId: "one" });
	panel.show("files");
	turn("turn:1");
	const first = review();
	expect(first).toBeDefined();
	panel.show("git");
	expect(useSidePanel.getState().tabs.map((tab) => tab.key)).toEqual(["files", "git"]);
	expect(review()).toBe(first);
	turn("turn:2");
	expect(useSidePanel.getState().tabs.map((tab) => tab.key)).toEqual(["files", "turn:2"]);
	expect(review()).toBe(first);
	useApp.setState({ activeSessionId: "two" });
	expect(review()).toBeUndefined();
	turn("turn:2");
	expect(review()).not.toBe(first);
	useApp.setState({ activeSessionId: "one" });
	expect(review()).toBe(first);
	expect(useSidePanel.getState().selected).toBe("turn:2");
	panel.closeTab("turn:2");
	expect(useSidePanel.getState().selected).toBe("files");
	panel.show("git");
	expect(review()).not.toBe(first);
});

it("replaces the reviewed plan on explicit navigation without taking over the changes tab", () => {
	const panel = useSidePanel.getState();
	const open = (id: string) =>
		panel.selectTab({
			key: `plan:${id}`,
			slot: "plan",
			plan: {
				sessionId: "one",
				interaction: { id, toolCallId: id, kind: "plan_approval", createdAt: 1, plan: id, planPath: "/plans/one.md" },
			},
		});
	useApp.setState({ activeSessionId: "one" });
	panel.show("git");
	open("first");
	open("second");
	const current = useSidePanel.getState();
	expect(current.tabs.map((entry) => entry.key)).toEqual(["git", "plan:second"]);
	expect(current.tabs[1]?.plan?.interaction.plan).toBe("second");
	expect(current.selected).toBe("plan:second");
	panel.closeTab("plan:second");
	expect(useSidePanel.getState().selected).toBe("git");
});
