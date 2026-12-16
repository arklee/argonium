import type { SessionMirror, SessionState, SessionSummary } from "@argonium/shared";

const MAX_IDLE = 10;
const MAX_BYTES = 128 * 1024 * 1024;

// A soft budget for immutable JSON snapshots, not a heap measurement. Never stringify large tool results.
const sizes = new WeakMap<SessionState, number>();
function estimatedBytes(state: SessionState): number {
	const cached = sizes.get(state);
	if (cached !== undefined) return cached;
	let bytes = 0;
	const stack: object[] = [state];
	while (stack.length && bytes <= MAX_BYTES) {
		const object = stack.pop()! as Record<string, unknown>;
		bytes += 40;
		for (const key in object) {
			const value = object[key];
			bytes += 8 + key.length * 2;
			if (typeof value === "string") bytes += value.length * 2;
			else if (value && typeof value === "object") stack.push(value);
		}
	}
	sizes.set(state, bytes);
	return bytes;
}

export interface CacheView {
	connected: boolean;
	activeSessionId?: string;
	sendingId?: string;
	globalClients: Record<string, unknown>;
}

/** Only owns ids and scheduling. The mirror remains the sole owner of live session state. */
export class SessionRetention {
	private readonly recent = new Set<string>();
	private readonly holds = new Map<string, number>();
	private readonly saved = new Set<string>();
	private readonly busy = new Set<string>();
	private cancel?: () => void;
	private disposed = false;
	evicting?: string;

	constructor(
		private readonly mirror: Pick<SessionMirror, "get" | "detach" | "isOpening" | "isSyncing">,
		private readonly view: () => CacheView,
	) {}

	listed(sessions: SessionSummary[]) {
		// A new session already has a path but no file until its first reply.
		this.saved.clear();
		this.busy.clear();
		for (const session of sessions) {
			if (session.messageCount > 0) this.saved.add(session.sessionPath);
			if (session.running || session.awaitingInput) this.busy.add(session.sessionId);
		}
		this.schedule();
	}

	touch(id: string) {
		this.recent.delete(id);
		this.recent.add(id);
		this.schedule();
	}

	forget(id: string) {
		this.recent.delete(id);
		if (!this.evicting) this.schedule();
	}

	/** Protect writes even before a prompt placeholder or a run_started event exists. */
	hold(id: string) {
		this.holds.set(id, (this.holds.get(id) ?? 0) + 1);
		return () => {
			const count = this.holds.get(id) ?? 0;
			if (count > 1) this.holds.set(id, count - 1);
			else this.holds.delete(id);
			this.schedule();
		};
	}

	schedule() {
		if (this.cancel || this.disposed) return;
		const run = () => {
			this.cancel = undefined;
			this.trim();
		};
		if (typeof requestIdleCallback === "function") {
			const handle = requestIdleCallback(run, { timeout: 1000 });
			this.cancel = () => cancelIdleCallback(handle);
		} else {
			const handle = setTimeout(run, 50);
			this.cancel = () => clearTimeout(handle);
		}
	}

	dispose() {
		this.disposed = true;
		this.cancel?.();
	}

	private trim() {
		const view = this.view();
		if (!view.connected) return;
		const keep = new Set<string>();
		// A session page shows the active session. Hidden navigation history must not pin its mirror.
		for (const id of [view.activeSessionId, view.sendingId]) if (id) keep.add(id);
		const hosts = new Set(Object.keys(view.globalClients));
		const idle: SessionState[] = [];
		// Prefer the active host, then the newest available host for each settings namespace.
		const ordered = [...this.recent].reverse().filter((id) => id !== view.activeSessionId);
		if (view.activeSessionId) ordered.unshift(view.activeSessionId);
		for (const id of ordered) {
			const state = this.mirror.get(id);
			if (!state) continue;
			for (const [namespace, client] of Object.entries(state.extensionClients ?? {})) {
				if (
					hosts.has(namespace) ||
					!(client.moduleHash || client.contributes.some((c) => c.slot === "settings.section"))
				)
					continue;
				hosts.add(namespace);
				keep.add(id);
			}
			for (const child of state.subagents ?? []) {
				if (child.status !== "running" && child.status !== "queued") continue;
				keep.add(id);
				if (child.sessionId) keep.add(child.sessionId);
			}
			if (keep.has(id)) continue;
			if (
				!state.sessionPath ||
				!(state.readOnly || this.saved.has(state.sessionPath)) ||
				this.holds.has(id) ||
				this.busy.has(id) ||
				this.mirror.isOpening(id) ||
				this.mirror.isSyncing(id) ||
				state.status !== "idle" ||
				state.retry ||
				state.compacting ||
				state.queue.steering.length ||
				state.queue.followUp.length ||
				state.pendingInteractions.length
			) {
				keep.add(id);
			} else idle.push(state);
		}
		for (const id of keep) {
			const parent = this.mirror.get(id)?.parentSessionId;
			if (parent) keep.add(parent);
		}
		let count = 0;
		let bytes = 0;
		const excess: string[] = [];
		for (const state of idle) {
			const id = state.sessionId;
			if (keep.has(id)) continue;
			count++;
			if (count <= MAX_IDLE && bytes <= MAX_BYTES) bytes += estimatedBytes(state);
			if (bytes > MAX_BYTES || count > MAX_IDLE) excess.push(id);
		}
		for (const id of excess.reverse()) {
			// detach synchronously forgets the state and emits to the store before the RPC completes.
			this.evicting = id;
			try {
				void this.mirror.detach(id);
			} finally {
				this.evicting = undefined;
			}
		}
	}
}
