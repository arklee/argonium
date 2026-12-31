import { afterEach, expect, it, vi } from "vitest";
import { workerRecovery } from "./recovery.ts";

afterEach(() => {
	vi.useRealTimers();
});

it("exposes process details only to the owner and consumes a pending retry exactly once", () => {
	vi.useFakeTimers();
	const start = vi.fn();
	const worker = workerRecovery(1, start);
	worker.online(1234);
	const original = worker.state();
	expect(original).toEqual({ slot: 1, ready: true, generation: expect.any(String) });
	expect(worker.status()).toMatchObject({ phase: "ready", pid: 1234, restarts: 0 });
	worker.lost();
	expect(worker.status().phase).toBe("closing");
	expect(worker.status().pid).toBeUndefined();
	worker.schedule();
	worker.schedule();
	const { generation, failures } = worker.status();
	expect(generation).not.toBe(original.generation);
	expect(worker.retry(original.generation, failures)).toBe(false);
	expect(worker.retry(generation, failures)).toBe(true);
	expect(worker.status().phase).toBe("starting");
	expect(worker.status().retryAt).toBeUndefined();
	expect(worker.retry(generation, failures)).toBe(false);
	worker.schedule();
	expect(worker.retry(generation, failures)).toBe(false);
	vi.advanceTimersByTime(499);
	expect(start).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(1);
	expect(start).toHaveBeenCalledTimes(2);
	worker.online(2345);
	expect(worker.status()).toMatchObject({ phase: "ready", generation, pid: 2345, restarts: 1 });
	expect(worker.retry(generation, failures)).toBe(false);
});

it("caps crash loops, resets after a stable run and cancels retries on shutdown", () => {
	vi.useFakeTimers();
	const start = vi.fn();
	const worker = workerRecovery(0, start);
	worker.online(100);
	worker.lost();
	for (const delay of [250, 500, 1000, 2000, 4000, 8000, 10000, 10000]) {
		worker.schedule();
		expect(worker.status().retryAt).toBe(Date.now() + delay);
		vi.advanceTimersByTime(delay);
	}
	expect(start).toHaveBeenCalledTimes(8);
	worker.schedule();
	const capped = worker.status();
	expect(worker.retry(capped.generation, capped.failures)).toBe(true);
	worker.schedule();
	expect(worker.status().retryAt).toBe(capped.retryAt);
	expect(worker.retry(capped.generation, capped.failures)).toBe(false);
	vi.advanceTimersByTime(10000);
	worker.online(101);
	vi.advanceTimersByTime(30000);
	worker.lost();
	worker.schedule();
	const { generation, retryAt, failures } = worker.status();
	expect(failures).toBe(1);
	expect(retryAt).toBe(Date.now() + 250);
	worker.stop();
	expect(worker.status().retryAt).toBeUndefined();
	worker.schedule();
	expect(worker.retry(generation, failures)).toBe(false);
	vi.runAllTimers();
	expect(start).toHaveBeenCalledTimes(10);
});
