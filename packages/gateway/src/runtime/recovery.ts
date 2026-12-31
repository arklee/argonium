import { randomUUID } from "node:crypto";
import type { WorkerState, WorkerStatus } from "@argonium/shared";

/** One timer per slot. Automatic and owner-initiated retries consume the same ticket. */
export function workerRecovery(slot: number, start: () => void) {
	const status: WorkerStatus = {
		slot,
		generation: randomUUID(),
		ready: false,
		phase: "starting",
		since: Date.now(),
		failures: 0,
		restarts: 0,
	};
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	let started = false;

	function retry(generation: string, attempt: number) {
		if (stopped || !timer || status.generation !== generation || status.failures !== attempt) return false;
		clearTimeout(timer);
		timer = undefined;
		delete status.retryAt;
		status.phase = "starting";
		status.since = Date.now();
		start();
		return true;
	}

	return {
		// The public welcome and worker_changed frames must not carry process details.
		state: (): WorkerState => ({ slot, generation: status.generation, ready: status.ready }),
		status: () => ({ ...status }),
		online(pid?: number) {
			if (started) status.restarts++;
			started = true;
			status.ready = true;
			status.phase = "ready";
			status.pid = pid;
			status.since = Date.now();
		},
		lost() {
			const now = Date.now();
			if (now - status.since >= 30_000) status.failures = 0;
			status.generation = randomUUID();
			status.ready = false;
			status.phase = "closing";
			delete status.pid;
			status.since = now;
		},
		schedule() {
			if (stopped || timer || status.ready) return;
			const delay = Math.min(250 * 2 ** Math.min(status.failures++, 6), 10_000);
			// The attempt counter also distinguishes retries scheduled in the same millisecond at the cap.
			const { generation, failures } = status;
			status.phase = "backoff";
			status.since = Date.now();
			status.retryAt = status.since + delay;
			timer = setTimeout(() => retry(generation, failures), delay);
		},
		retry,
		stop() {
			stopped = true;
			clearTimeout(timer);
			timer = undefined;
			delete status.retryAt;
		},
	};
}
