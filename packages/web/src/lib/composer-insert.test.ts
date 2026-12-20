import { createEmptySessionState, type EnvironmentInfo } from "@argonium/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { composerDraftKey, loadDraft, saveDraft } from "@/lib/drafts";
import { useApp } from "@/stores/app";
import {
	captureComposer,
	deliverDictation,
	getComposerTarget,
	onComposerReady,
	registerComposer,
	watchComposer,
} from "./composer-insert";

const cwd = "/same";
const a = createEmptySessionState({ sessionId: "a", cwd });
const b = createEmptySessionState({ sessionId: "b", cwd });
const environment = { id: "local" } as EnvironmentInfo;
const connection = { status: "connected" as const, environment, capabilities: [] };
const item = { path: "/same/file", ref: "file", name: "file", isDir: false };
const editor = () => ({
	insert: vi.fn(() => true),
	addPath: vi.fn(() => true),
	getText: vi.fn(() => ""),
	setText: vi.fn(() => true),
	insertText: vi.fn(() => true),
});

beforeEach(() => {
	useApp.setState({ connection, environment, activeSessionId: "a", sessionStates: { a, b } });
	return watchComposer();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	useApp.setState(useApp.getInitialState(), true);
});

it("keeps text, folded pastes and attachments separate when dictation and another blank share a folder", () => {
	const storage = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => storage.get(key),
		setItem: (key: string, value: string) => storage.set(key, value),
	});
	const sessions = { a, b };
	const first = composerDraftKey(a, sessions);
	const second = composerDraftKey(b, sessions);
	const files = [
		{ id: "1", name: "a.txt", ref: "a.txt", openPath: "a.txt", isDir: false, source: "workspace" as const },
	];
	const pastes = [{ id: 1, marker: "[paste]", text: "folded" }];
	saveDraft(environment.id, first, "written [paste]", pastes, files);
	saveDraft(environment.id, second, "other");
	expect(loadDraft(environment.id, first)).toEqual({ text: "written [paste]", pastes, files });
	saveDraft(environment.id, first, "written [paste] speech", pastes, files);
	expect(loadDraft(environment.id, second)).toEqual({ text: "other", pastes: [], files: [] });
});

it("routes paths, selection and dictation to exactly one mounted composer, preserving it across deltas", () => {
	const target = getComposerTarget()!;
	const first = editor();
	const dispose = registerComposer(target, first)!;
	const second = editor();
	expect(registerComposer(target, second)).toBeUndefined();
	expect(captureComposer("b")).toBeUndefined();
	const binding = captureComposer("a")!;
	useApp.setState({ sessionStates: { a: { ...a, status: "running" }, b } });
	expect(captureComposer("a")).toBe(binding);
	expect(binding.addPath(item)).toBe(true);
	expect(first.addPath).toHaveBeenCalledWith(item, binding.signal);
	expect(binding.insert("音", "transcript")).toBe(true);
	expect(first.insert).toHaveBeenCalledWith("音", "transcript");
	expect(second.insert).not.toHaveBeenCalled();
	dispose();
	registerComposer(target, second);
	dispose();
	expect(binding.signal.aborted).toBe(true);
	expect(binding.insert("late", "transcript")).toBe(false);
	expect(binding.addPath(item)).toBe(false);
	expect(captureComposer("a")?.insert("selected")).toBe(true);
	expect(second.insert).toHaveBeenCalledTimes(1);
});

it("revokes waiting reviews and old editor bindings across batched switches, reloads and read-only changes", async () => {
	for (const change of [
		{ activeSessionId: "b" },
		{ sessionStates: { a: { ...a, cwd: "/other" } } },
		{ sessionStates: { a: { ...a, readOnly: true } } },
		{ unloadedSessions: { a: true as const } },
		{ syncingSessions: { a: true as const } },
		{ environment: { ...environment, id: "remote" } },
		{ connection: { ...connection } },
		{ connection: undefined },
	]) {
		const target = getComposerTarget()!;
		const review = vi.fn();
		onComposerReady(target, review);
		const first = editor();
		registerComposer(target, first);
		const old = captureComposer("a")!;
		const previous = useApp.getState();
		useApp.setState(change);
		expect(captureComposer("a")).toBeUndefined();
		useApp.setState(previous, true);
		expect(registerComposer(target, first)).toBeUndefined();
		registerComposer(getComposerTarget()!, editor())?.();
		await Promise.resolve();
		expect(old.signal.aborted).toBe(true);
		expect(old.insert("late")).toBe(false);
		expect(review).not.toHaveBeenCalled();
		expect(first.insert).not.toHaveBeenCalled();
	}
});

it.each(["b", "welcome", "mounting", "remounted"])(
	"delivers a transcript exactly once to A, even with two blank sessions sharing a cwd (finish on %s)",
	async (finishOn) => {
		useApp.setState({ voiceSessionId: "a", voiceCapability: "audio.transcribe" });
		const old = editor();
		registerComposer(getComposerTarget()!, old);
		const original = captureComposer("a")!.signal;
		useApp.setState({ activeSessionId: "b" });
		const other = editor();
		registerComposer(getComposerTarget()!, other);
		expect(original.aborted).toBe(true);
		const next = editor();
		if (finishOn === "welcome") useApp.setState({ activeSessionId: undefined });
		if (finishOn === "mounting" || finishOn === "remounted") useApp.setState({ activeSessionId: "a" });
		if (finishOn === "remounted") registerComposer(getComposerTarget()!, next);
		expect(deliverDictation("a", "speech", original)).toBe(finishOn === "remounted" ? "inserted" : "queued");
		useApp.setState({ voiceSessionId: undefined, voiceCapability: undefined });
		expect(deliverDictation("a", "late", original)).toBeUndefined();
		await Promise.resolve();
		if (finishOn !== "remounted") {
			expect(useApp.getState().dictationDrafts.a?.text).toBe("speech");
			useApp.setState({ activeSessionId: "a" });
			registerComposer(getComposerTarget()!, old)!();
			registerComposer(getComposerTarget()!, next);
			await Promise.resolve();
		}
		expect(next.insert).toHaveBeenCalledExactlyOnceWith("speech", "appendTranscript");
		expect(next.setText).not.toHaveBeenCalled();
		expect(old.insert).not.toHaveBeenCalled();
		expect(other.insert).not.toHaveBeenCalled();
		expect(useApp.getState().dictationDrafts).toEqual({});
	},
);

it("delivers only once after StrictMode remount and expires a missing composer", async () => {
	vi.useFakeTimers();
	const target = getComposerTarget()!;
	const review = vi.fn();
	onComposerReady(target, review);
	registerComposer(target, editor())!();
	const dispose = registerComposer(target, editor())!;
	await Promise.resolve();
	expect(review).toHaveBeenCalledExactlyOnceWith(captureComposer("a"));
	dispose();
	const missing = vi.fn();
	onComposerReady(target, missing);
	vi.runAllTimers();
	registerComposer(target, editor());
	await Promise.resolve();
	expect(missing).toHaveBeenCalledExactlyOnceWith(undefined);
	expect(review).toHaveBeenCalledTimes(1);
});
