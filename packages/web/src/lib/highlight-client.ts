import type { HighlightOutput, HighlightRequest } from "./highlight-types";

const MAX_PENDING = 48;
const MAX_CACHE_COST = 32_000;
const MAX_CACHE_ENTRIES = 128;
const TIMEOUT_MS = 15_000;

type Listener = (result: HighlightOutput) => void;
interface Task {
	key: string;
	input: HighlightRequest;
	listeners: Set<Listener>;
}

/** One job in flight. Keep the backlog here so unmounted views can withdraw work before it is posted. */
export class HighlightClient {
	private worker?: Worker;
	private active?: Task;
	private timer?: ReturnType<typeof setTimeout>;
	private pending = new Map<string, Task>();
	private cache = new Map<string, { result?: HighlightOutput; cost: number }>();
	private cost = 0;

	/** A render can reuse tokens immediately. Only subscribe to missing work after commit. */
	prepare(input: HighlightRequest) {
		const key = JSON.stringify(input);
		const cached = this.lookup(key);
		return {
			result: cached?.result,
			subscribe: cached ? undefined : (listener: Listener) => this.subscribe(key, input, listener),
		};
	}

	private lookup(key: string) {
		const hit = this.cache.get(key);
		if (hit) {
			this.cache.delete(key);
			this.cache.set(key, hit);
		}
		return hit;
	}

	private subscribe(key: string, input: HighlightRequest, listener: Listener) {
		// Another view may have completed the same work between render and commit.
		const hit = this.lookup(key);
		if (hit) {
			let cancelled = false;
			queueMicrotask(() => {
				if (!cancelled && hit.result) listener(hit.result);
			});
			return () => {
				cancelled = true;
			};
		}

		let task = this.active?.key === key ? this.active : this.pending.get(key);
		if (!task) {
			if (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
			task = { key, input, listeners: new Set() };
			this.pending.set(key, task);
		}
		task.listeners.add(listener);
		this.pump();
		return () => {
			task.listeners.delete(listener);
			if (!task.listeners.size && this.pending.get(key) === task) this.pending.delete(key);
		};
	}

	private pump() {
		if (this.active) return;
		const task = this.pending.values().next().value;
		if (!task) return;
		this.pending.delete(task.key);
		this.active = task;
		try {
			this.worker ??= new Worker(new URL("./highlight.worker.ts", import.meta.url), {
				type: "module",
			});
			const worker = this.worker;
			worker.onmessage = ({ data }: MessageEvent<HighlightOutput | undefined>) => {
				if (this.active !== task) return;
				clearTimeout(this.timer);
				this.active = undefined;
				worker.onmessage = worker.onerror = worker.onmessageerror = null;
				this.remember(task.key, data);
				this.pump();
				if (data) for (const listener of task.listeners) listener(data);
			};
			// A failed grammar import may never invoke the plugin callback.
			const fail = () => {
				if (this.active !== task) return;
				this.reset();
				this.pending.clear();
			};
			worker.onerror = worker.onmessageerror = fail;
			this.timer = setTimeout(() => {
				if (this.active !== task) return;
				// A single slow grammar must not starve the other languages waiting behind it.
				this.reset();
				this.pump();
			}, TIMEOUT_MS);
			worker.postMessage(task.input);
		} catch {
			this.reset();
			this.pending.clear();
		}
	}

	private reset() {
		clearTimeout(this.timer);
		this.worker?.terminate();
		this.worker = undefined;
		this.active = undefined;
	}

	private remember(key: string, result?: HighlightOutput) {
		// Charge for source, rows and spans. Remember over-budget results too.
		const cost = Math.ceil(key.length / 64) + (result?.tokens.reduce((sum, row) => sum + row.length + 1, 0) ?? 0);
		this.cache.set(key, { result, cost });
		this.cost += cost;
		while (this.cost > MAX_CACHE_COST || this.cache.size > MAX_CACHE_ENTRIES) {
			const [oldest, entry] = this.cache.entries().next().value!;
			this.cache.delete(oldest);
			this.cost -= entry.cost;
		}
	}
}

export const highlighter = new HighlightClient();
