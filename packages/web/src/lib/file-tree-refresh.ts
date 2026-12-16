import type { AgentClient } from "@argonium/shared";

const readOnly = new Set(["read", "grep", "find", "ls"]);
type Visibility = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

/** Subscribe only while the file tree is mounted and connected. No backend filesystem watch needed. */
export function watchFileTree(
	client: Pick<AgentClient, "onSessionEvent">,
	cwd: string,
	sessionCwd: (id: string) => string | undefined,
	refresh: () => void,
	visibility: Visibility = document,
	mode: "editor" | "tree" = "editor",
): () => void {
	const reads = new Map<string, Set<string>>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const schedule = () => {
		if (visibility.visibilityState !== "visible") return;
		timer ??= setTimeout(() => {
			timer = undefined;
			if (visibility.visibilityState === "visible") refresh();
		}, 200);
	};
	const sync = () => {
		if (mode === "editor") return schedule();
		clearTimeout(timer);
		timer = undefined;
		if (visibility.visibilityState === "visible") refresh();
	};
	sync();
	const unsubscribe = client.onSessionEvent(({ sessionId, event }) => {
		if (mode === "tree") {
			if (event.type === "tool_started") {
				if (event.source === "builtin" && readOnly.has(event.name) && sessionCwd(sessionId) === cwd) {
					const ids = reads.get(sessionId) ?? new Set<string>();
					ids.add(event.toolCallId);
					reads.set(sessionId, ids);
				}
				return;
			}
			if (event.type === "tool_ended" && reads.get(sessionId)?.delete(event.toolCallId)) return;
			if (event.type === "run_settled") reads.delete(sessionId);
		}
		if (event.type !== "tool_ended" && event.type !== "run_settled") return;
		if (sessionCwd(sessionId) === cwd) schedule();
	});
	const poll = setInterval(sync, 10_000);
	visibility.addEventListener("visibilitychange", sync);
	return () => {
		unsubscribe();
		clearInterval(poll);
		clearTimeout(timer);
		visibility.removeEventListener("visibilitychange", sync);
	};
}

/**
 * Runs `task(key)` at most once at a time per key. Calls made while it runs collapse into one more run
 * afterwards, so a refresh that arrives mid-request is delayed, never lost. `reset` forgets runs in flight
 * (their completion no longer triggers anything), for unmount or a cwd switch.
 */
export function coalescer<K>(task: (key: K) => Promise<unknown>, limit = Infinity) {
	const running = new Map<K, { again: boolean }>();
	const pending = new Set<K>();
	let active = 0;
	const drain = () => {
		for (const key of pending) {
			if (active >= limit) break;
			pending.delete(key);
			active++;
			const entry = { again: false };
			running.set(key, entry);
			void task(key)
				.catch(() => {})
				.finally(() => {
					active--;
					if (running.get(key) === entry) {
						running.delete(key);
						if (entry.again) pending.add(key);
					}
					drain();
				});
		}
	};
	const run = (key: K): void => {
		const current = running.get(key);
		if (current) {
			current.again = true;
			return;
		}
		pending.add(key);
		drain();
	};
	return {
		run,
		reset: () => {
			running.clear();
			pending.clear();
		},
	};
}

type TreeClient = Pick<AgentClient, "onSessionEvent" | "onGlobalEvent">;

// A remount can overlap the previous tree's outstanding requests. Keep those slots occupied
// until they actually finish, but dispatch queued work to the latest tree only.
function listingQueue() {
	const next = new Map<string, () => Promise<void>>();
	const loader = coalescer(async (key: string) => {
		const task = next.get(key);
		next.delete(key);
		await task?.();
	}, 4);
	return {
		enqueue(key: string, task: () => Promise<void>) {
			next.set(key, task);
			loader.run(key);
		},
		cancel(prefix: string) {
			for (const key of next.keys()) if (key.startsWith(prefix)) next.delete(key);
		},
	};
}
const queues = new WeakMap<TreeClient, ReturnType<typeof listingQueue>>();

/** One connected, visible tree. A collapsed listing stays cached until invalidated. */
export function scheduleFileTree(
	client: TreeClient,
	cwd: string,
	sessionCwd: (id: string) => string | undefined,
	initial: readonly string[],
	fetchDir: (path: string, current: () => boolean) => Promise<void>,
	visibility: Visibility = document,
) {
	let live = true;
	let open = new Set([cwd, ...initial]);
	const clean = new Set<string>();
	const visible = () => live && visibility.visibilityState === "visible";
	const queue = queues.get(client) ?? listingQueue();
	queues.set(client, queue);
	const prefix = `${JSON.stringify(cwd)}:`;
	const ensure = (path: string) => {
		if (!visible() || !open.has(path) || clean.has(path)) return;
		clean.add(path);
		queue.enqueue(prefix + path, async () => {
			if (!visible() || !open.has(path)) {
				clean.delete(path);
				return;
			}
			await fetchDir(path, () => live);
		});
	};
	const refresh = () => {
		clean.clear();
		for (const path of open) ensure(path);
	};
	const stop = watchFileTree(client, cwd, sessionCwd, refresh, visibility, "tree");
	const unsubscribe = client.onGlobalEvent((event) => {
		if (event.type !== "fs_changed") return;
		for (const path of event.directories) {
			clean.delete(path);
			ensure(path);
		}
	});
	return {
		refresh,
		expand(paths: readonly string[]) {
			open = new Set([cwd, ...paths]);
			for (const path of open) ensure(path);
		},
		dispose() {
			live = false;
			queue.cancel(prefix);
			unsubscribe();
			stop();
		},
	};
}
