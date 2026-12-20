import type { AgentClient, GitStatus, MethodName, MethodParams, MethodResult } from "@argonium/shared";
import { coalescer } from "./file-tree-refresh";

// Only reads can be coalesced, paused while hidden or retried on refresh.
type GitMethod = Exclude<Extract<MethodName, `git.${string}`>, "git.write">;
export class GitRefreshPaused extends Error {}

export function gitQueue(client: Pick<AgentClient, "request">, connected = () => true, visible = () => true) {
	const pending = new Map<string, { promise: Promise<unknown>; run: () => Promise<void> }>();
	const queue = coalescer<string>(async (key) => pending.get(key)?.run(), 4);
	return function request<M extends GitMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
		const key = JSON.stringify([method, params], Object.keys(params).sort());
		const current = pending.get(key);
		if (current) return current.promise as Promise<MethodResult<M>>;
		let run!: () => Promise<void>;
		const promise = new Promise<MethodResult<M>>((resolve, reject) => {
			run = async () => {
				// Mutable reads may receive a new invalidation while in flight. Queue one trailing read.
				const immutable = method === "git.commitFiles" || method === "git.commitDiff";
				if (!immutable) pending.delete(key);
				try {
					if (!connected()) throw new GitRefreshPaused("Disconnected");
					// Recheck when a slot opens: a poll of many repositories can outlive the panel.
					if (!immutable && !visible()) throw new GitRefreshPaused();
					const result = await client.request(method, params);
					if (!connected()) throw new GitRefreshPaused("Disconnected");
					resolve(result);
				} catch (error) {
					reject(error);
				} finally {
					if (immutable) pending.delete(key);
				}
			};
		});
		pending.set(key, { promise, run });
		queue.run(key);
		return promise;
	};
}
/** Status does not describe all refs. Remember invalidations while the log is collapsed or hidden. */
export function logRefresh() {
	let identity: string | undefined;
	let dirty = true;
	let last = 0;
	return {
		invalidate() {
			dirty = true;
		},
		update(status: GitStatus) {
			const next = JSON.stringify([status.head, status.branch, status.upstream, status.ahead, status.behind]);
			dirty ||= next !== identity;
			identity = next;
		},
		due(now = Date.now()) {
			if (!dirty && now - last < 60_000) return false;
			dirty = false;
			last = now;
			return true;
		},
	};
}

export function watchGit(
	client: Pick<AgentClient, "onGlobalEvent">,
	repoRoot: string,
	refresh: (changed: boolean) => void,
	visibility: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = document,
) {
	let changed = false;
	const sync = () => {
		if (visibility.hidden) return;
		refresh(changed);
		changed = false;
	};
	const off = client.onGlobalEvent((event) => {
		if (event.type !== "git_changed" || event.repoRoot !== repoRoot) return;
		changed = true;
		sync();
	});
	const timer = setInterval(sync, 10_000);
	visibility.addEventListener("visibilitychange", sync);
	sync();
	return () => {
		off();
		clearInterval(timer);
		visibility.removeEventListener("visibilitychange", sync);
	};
}

export function commitListing(
	request: ReturnType<typeof gitQueue>,
	params: MethodParams<"git.commitFiles">,
	lightweight: boolean,
) {
	return lightweight ? request("git.commitFiles", params) : request("git.commitDiff", params);
}
