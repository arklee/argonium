import type { PetPackage } from "./types";
export interface StoredSkin {
	id: string;
	createdAt: number;
	pkg: PetPackage;
}
type Summary = { id: string; name: string; createdAt: number };
export interface SkinStore {
	list(): Promise<Summary[]>;
	get(id: string): Promise<StoredSkin | undefined>;
	put(pkg: PetPackage): Promise<string>;
	remove(id: string): Promise<void>;
}

export function indexedDbSkinStore(factory: IDBFactory = indexedDB): SkinStore {
	// Resolve writes only after commit. Close each connection so upgrades aren't blocked.
	function run<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => () => T) {
		return new Promise<T>((resolve, reject) => {
			const open = factory.open("argon-pet", 1);
			open.onupgradeneeded = () => open.result.createObjectStore("skins", { keyPath: "id" });
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				try {
					const tx = db.transaction("skins", mode);
					tx.onabort = () => reject(tx.error);
					const result = operation(tx.objectStore("skins"));
					tx.oncomplete = () => resolve(result());
				} catch (error) {
					reject(error);
				} finally {
					db.close();
				}
			};
		});
	}
	return {
		list: () =>
			run("readonly", (store) => {
				const list: Summary[] = [];
				const request = store.openCursor();
				request.onsuccess = () => {
					const cursor = request.result;
					if (!cursor) return;
					const { id, createdAt, pkg }: StoredSkin = cursor.value;
					list.push({ id, createdAt, name: pkg.manifest.name });
					cursor.continue();
				};
				return () => list;
			}),
		get: (id) =>
			run<StoredSkin | undefined>("readonly", (store) => {
				const request = store.get(id);
				return () => request.result;
			}),
		put: (pkg) =>
			run("readwrite", (store) => {
				const id = crypto.randomUUID();
				store.put({ id, createdAt: Date.now(), pkg });
				return () => id;
			}),
		remove: (id) =>
			run("readwrite", (store) => {
				store.delete(id);
				return () => undefined;
			}),
	};
}
