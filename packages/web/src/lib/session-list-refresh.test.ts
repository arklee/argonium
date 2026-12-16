import { afterEach, expect, it, vi } from "vitest";
import { sessionListRefresh } from "./session-list-refresh";

afterEach(() => {
	vi.useRealTimers();
});

it("loads immediately, coalesces bursts, and only trails a dirty window", async () => {
	vi.useFakeTimers();
	const load = vi.fn(async () => []);
	const refresh = sessionListRefresh(load, vi.fn());
	for (let i = 0; i < 100; i++) refresh.notify();
	expect(load).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(99);
	expect(load).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1000);
	expect(load).toHaveBeenCalledTimes(2);
});

it("serializes requests and resolves explicit callers after the covering list, not the older one", async () => {
	vi.useFakeTimers();
	const releases: Array<() => void> = [];
	const load = vi.fn(() => new Promise<[]>((resolve) => releases.push(() => resolve([]))));
	const apply = vi.fn();
	const refresh = sessionListRefresh(load, apply);
	refresh.notify();
	refresh.notify();
	const done = vi.fn();
	const pending = Promise.all([refresh.refresh(), refresh.refresh()]).then(done);
	expect(load).toHaveBeenCalledTimes(1);
	releases.shift()!();
	await vi.advanceTimersByTimeAsync(0);
	expect(apply).toHaveBeenCalledTimes(1);
	expect(load).toHaveBeenCalledTimes(2);
	expect(done).not.toHaveBeenCalled();
	releases.shift()!();
	await pending;
	expect(apply).toHaveBeenCalledTimes(2);
	await vi.runAllTimersAsync();
	expect(load).toHaveBeenCalledTimes(2);
});

it("drops in-flight results and queued work on disconnect", async () => {
	vi.useFakeTimers();
	const load = vi.fn(async () => []);
	const apply = vi.fn();
	const refresh = sessionListRefresh(load, apply);
	refresh.notify();
	const pending = refresh.refresh();
	refresh.dispose();
	await pending;
	await vi.runAllTimersAsync();
	expect(apply).not.toHaveBeenCalled();
	expect(load).toHaveBeenCalledTimes(1);
});
