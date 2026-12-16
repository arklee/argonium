import { expect, it } from "vitest";
import { indexedDbSkinStore, petPackageFromFiles, type StoredSkin } from "./index";

function memoryFactory() {
	const rows = new Map<string, StoredSkin>();
	let created = false;
	const store = {
		put: (row: StoredSkin) => rows.set(row.id, structuredClone(row)),
		get: (id: string) => ({ result: structuredClone(rows.get(id)) }),
		delete: (id: string) => rows.delete(id),
		openCursor() {
			const values = rows.values();
			const request: { result?: { value: StoredSkin; continue: () => void }; onsuccess?: () => void } = {};
			function next() {
				const item = values.next();
				request.result = item.done ? undefined : { value: item.value, continue: next };
				request.onsuccess?.();
			}
			queueMicrotask(next);
			return request;
		},
	};
	const db = {
		createObjectStore(name: string, options: IDBObjectStoreParameters) {
			expect([name, options.keyPath]).toEqual(["skins", "id"]);
			created = true;
		},
		transaction(name: string) {
			expect(created && name === "skins").toBe(true);
			const tx = { objectStore: () => store, oncomplete: () => {} };
			queueMicrotask(() => queueMicrotask(() => tx.oncomplete()));
			return tx;
		},
		close() {},
	};
	return {
		open(name: string) {
			expect(name).toBe("argon-pet");
			const request = { result: db, onupgradeneeded: () => {}, onsuccess: () => {} };
			queueMicrotask(() => {
				if (!created) request.onupgradeneeded();
				request.onsuccess();
			});
			return request;
		},
	} as unknown as IDBFactory;
}

it("persists distinct skins across store instances and lists only metadata", async () => {
	const factory = memoryFactory();
	const store = indexedDbSkinStore(factory);
	const pkg = await petPackageFromFiles([{ name: "idle.svg", bytes: new TextEncoder().encode("<svg/>") }], "Kit");
	const id = await store.put(pkg);
	const second = await store.put(pkg);
	expect(second).not.toBe(id);
	expect(await indexedDbSkinStore(factory).get(id)).toEqual({ id, pkg, createdAt: expect.any(Number) });
	expect(await store.list()).toEqual([id, second].map((id) => ({ id, name: "Kit", createdAt: expect.any(Number) })));
	await store.remove(id);
	expect(await store.get(id)).toBeUndefined();
	expect(await store.list()).toHaveLength(1);
});
