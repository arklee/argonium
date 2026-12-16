import type { SessionSummary } from "@argonium/shared";

/** One scheduler per connection. Events are leading + trailing, user actions bypass the cooldown. */
export function sessionListRefresh(load: () => Promise<SessionSummary[]>, apply: (list: SessionSummary[]) => void) {
	let disposed = false;
	let running = false;
	let dirty = false;
	let cooldown: ReturnType<typeof setTimeout> | undefined;
	let waiters: Array<() => void> = [];
	let current: Array<() => void> = [];

	async function drain() {
		if (disposed || running || !dirty || (cooldown !== undefined && !waiters.length)) return;
		running = true;
		dirty = false;
		current = waiters;
		waiters = [];
		clearTimeout(cooldown);
		cooldown = setTimeout(() => {
			cooldown = undefined;
			void drain();
		}, 100);
		try {
			const sessions = await load();
			if (!disposed) apply(sessions);
		} catch (error) {
			if (!disposed) console.warn("sessions.list failed", error);
		} finally {
			for (const resolve of current) resolve();
			current = [];
			running = false;
			void drain();
		}
	}

	return {
		notify() {
			dirty = true;
			void drain();
		},
		refresh() {
			if (disposed) return Promise.resolve();
			return new Promise<void>((resolve) => {
				waiters.push(resolve);
				dirty = true;
				void drain();
			});
		},
		dispose() {
			disposed = true;
			clearTimeout(cooldown);
			for (const resolve of [...current, ...waiters]) resolve();
			current = [];
			waiters = [];
		},
	};
}
