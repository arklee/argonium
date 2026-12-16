import type { AgentClient, ConnectionState, ImageData, MethodParams } from "@argonium/shared";

// Session and item ids may recur in another backend. Drop its image cache with the connection.
const caches = new WeakMap<ConnectionState, Map<string, Promise<ImageData[]>>>();

export function loadSessionImages(client: AgentClient, ref: MethodParams<"sessions.getImages">): Promise<ImageData[]> {
	const connection = client.connection;
	if (connection.status !== "connected") return Promise.resolve([]);
	let cache = caches.get(connection);
	if (!cache) {
		cache = new Map();
		caches.set(connection, cache);
	}
	const key = JSON.stringify([ref.sessionId, ref.toolCallId, ref.itemId]);
	let pending = cache.get(key);
	if (!pending) {
		pending = client.request("sessions.getImages", ref).then((r) => r.images);
		// Do not cache failures or empty answers (the entry may not be written yet).
		pending.then(
			(images) => images.length === 0 && cache.delete(key),
			() => cache.delete(key),
		);
		cache.set(key, pending);
	}
	return pending;
}
