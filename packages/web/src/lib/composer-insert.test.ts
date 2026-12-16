import { createEmptySessionState, type EnvironmentInfo } from "@argonium/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useApp } from "@/stores/app";
import {
	captureComposer,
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
	useApp.setState(useApp.getInitialState(), true);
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

it("revokes waiting reviews and in-flight recordings across batched switches, reloads and read-only changes", async () => {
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
