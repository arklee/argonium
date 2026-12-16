import { RequestError } from "../server.ts";

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([key, item]) => [key, canonical(item)]),
		);
	return value;
}

export class FsOperations {
	private readonly entries = new Map<string, { key: string; promise: Promise<unknown>; settled: boolean }>();
	run<T>(id: string | undefined, method: string, params: object, action: () => Promise<T>): Promise<T> {
		if (id === undefined) return action();
		if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(id))
			throw new RequestError("bad_request", "Invalid operationId");
		const key = JSON.stringify([method, canonical(params)]);
		const existing = this.entries.get(id);
		if (existing) {
			if (existing.key !== key)
				throw new RequestError("bad_request", "operationId already used with different parameters");
			return existing.promise as Promise<T>;
		}
		const entry = { key, promise: Promise.resolve().then(action) as Promise<unknown>, settled: false };
		this.entries.set(id, entry);
		const settle = () => {
			entry.settled = true;
			this.entries.delete(id);
			this.entries.set(id, entry);
			let count = [...this.entries.values()].filter((item) => item.settled).length;
			for (const [key, item] of this.entries) {
				if (count <= 256) break;
				if (item.settled) {
					this.entries.delete(key);
					count--;
				}
			}
		};
		void entry.promise.then(settle, settle);
		return entry.promise as Promise<T>;
	}
}
