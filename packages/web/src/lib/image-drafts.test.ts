import { createEmptySessionState, type EnvironmentInfo, type SessionSummary, type UserInfo } from "@argonium/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useApp } from "@/stores/app";
import { useUsers } from "@/stores/users";
import { beginImageSend, readDraftImage, removeImage, useImageDrafts } from "./image-drafts";

const a = createEmptySessionState({ sessionId: "a", cwd: "/same" });
const b = createEmptySessionState({ sessionId: "b", cwd: "/same" });
const environment = { id: "local" } as EnvironmentInfo;
const me: UserInfo = {
	id: "me",
	name: "Me",
	createdAt: 0,
	deviceCount: 1,
	online: true,
	current: true,
	admin: true,
	projects: [],
};
const draft = (id = "a") => useImageDrafts.getState().get(id);
const images = (id = "a") => draft(id)?.slots.map((s) => s.image?.data);
const select = (id: string) => useApp.setState({ activeSessionId: id });
const image = (data: string) => ({ mimeType: "image/png", data });
const add = (id: string, data: string) => readDraftImage(id, "same.png", 10, async () => image(data), vi.fn());
function pending(bytes = 10) {
	let resolve!: (value: ReturnType<typeof image>) => void;
	const read = new Promise<ReturnType<typeof image>>((done) => {
		resolve = done;
	});
	const done = readDraftImage("a", "late.png", bytes, () => read, vi.fn());
	return () => {
		resolve(image("late"));
		return done;
	};
}

beforeEach(() => {
	useUsers.setState({ loaded: true, users: [me] });
	useApp.setState({
		connection: { status: "connected", environment, capabilities: [] },
		gatewayUrl: "ws://one",
		environment,
		activeSessionId: "a",
		sessionStates: { a, b },
	});
});

afterEach(() => {
	useApp.setState(useApp.getInitialState(), true);
	useUsers.getState().clear();
});

it("keeps in-flight reads in order across A → B → A, even for two blank sessions in one folder", async () => {
	const finish = pending();
	await add("a", "second");
	select("b");
	expect(draft("b")).toBeUndefined();
	await add("b", "other");
	select("a");
	expect(beginImageSend("a", draft())).toBeUndefined();
	await finish();
	expect(images()).toEqual(["late", "second"]);
	expect(images("b")).toEqual(["other"]);
});

it("keeps a failed submission and acknowledges only the original images after switching", async () => {
	await add("a", "first");
	const stale = draft();
	const fail = beginImageSend("a", stale)!;
	select("b");
	fail(false);
	select("a");
	expect(images()).toEqual(["first"]);
	expect(beginImageSend("a", stale)).toBeUndefined();
	const sent = beginImageSend("a", draft())!;
	select("b");
	await add("b", "other");
	select("a");
	expect(beginImageSend("a", draft())).toBeUndefined();
	const finish = pending();
	await add("a", "new");
	select("b");
	sent(true);
	await finish();
	expect(images()).toEqual(["late", "new"]);
	expect(images("b")).toEqual(["other"]);
});

it("does not resurrect removed slots or leave a failed read blocking send", async () => {
	const finish = pending();
	removeImage("a", draft()!.slots[0]!.id);
	await add("a", "new");
	await finish();
	await expect(readDraftImage("a", "bad", 10, () => Promise.reject(Error("bad")), vi.fn())).rejects.toThrow("bad");
	expect(images()).toEqual(["new"]);
	removeImage("a", draft()!.slots[0]!.id);
	expect(draft()).toBeUndefined();
});

it("ignores stale completions even after the same session ID is reused on another gateway", async () => {
	await add("a", "old");
	const sent = beginImageSend("a", draft())!;
	const finish = pending();
	useApp.setState({ gatewayUrl: "ws://two" });
	await add("a", "new");
	const current = beginImageSend("a", draft())!;
	sent(true);
	await finish();
	expect(images()).toEqual(["new"]);
	expect(beginImageSend("a", draft())).toBeUndefined();
	current(true);
	expect(draft()).toBeUndefined();
});

it("reserves encoded size across sessions before starting a read, without evicting another draft", async () => {
	const bytes = 20 * 1024 * 1024;
	const first = pending(bytes);
	const second = pending(bytes);
	select("b");
	const read = vi.fn(async () => image("other"));
	const full = vi.fn();
	await readDraftImage("b", "big", bytes, read, full);
	expect(read).not.toHaveBeenCalled();
	expect(full).toHaveBeenCalledOnce();
	await Promise.all([first(), second()]);
	await readDraftImage("b", "big", bytes, read, full);
	expect(images()).toEqual(["late", "late"]);
	expect(images("b")).toEqual(["other"]);
});

it("keeps ready and pending images when only the active blank session is listed", async () => {
	const blank = (sessionId: string) => ({ sessionId, messageCount: 0 }) as SessionSummary;
	useApp.setState({ sessions: [blank("a")] });
	await add("a", "ready");
	const finish = pending();
	useApp.setState({ activeSessionId: "b", sessions: [blank("b")] });
	await finish();
	expect(draft("b")).toBeUndefined();
	useApp.setState({ activeSessionId: "a", sessions: [blank("a")] });
	expect(images()).toEqual(["ready", "late"]);
});

it("survives mirror eviction but drops a deleted session and its pending read", async () => {
	useApp.setState({ sessions: [{ sessionId: "a", messageCount: 1 } as SessionSummary] });
	await add("a", "saved");
	const finish = pending();
	useApp.setState({ activeSessionId: "b", sessionStates: { b } });
	expect(images()).toEqual(["saved", undefined]);
	useApp.setState({ sessions: [] });
	await finish();
	expect(draft()).toBeUndefined();
});

it.each([
	() => useApp.setState({ connection: undefined }),
	() => useApp.setState({ gatewayUrl: "ws://two" }),
	() => useApp.setState({ environment: { ...environment, id: "remote" } }),
	() => useApp.setState({ memberView: true }),
	() => useApp.setState({ sessionStates: { a: { ...a, readOnly: true } } }),
	() => useUsers.setState({ users: [{ ...me, id: "other" }] }),
	() => useUsers.setState({ users: [{ ...me, admin: false }] }),
])("invalidates ready and pending images on access loss or identity change %#", async (change) => {
	await add("a", "private");
	const finish = pending();
	select("b");
	change();
	await finish();
	expect(draft()).toBeUndefined();
});
