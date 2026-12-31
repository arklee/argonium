import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GatewayConfig } from "../config.ts";

interface Manifest {
	count: number;
	// Pre-identity pools only recorded the count. Adopt them once, after checking all session prefixes.
	databases?: string[];
}

function manifest(home: string): Manifest | undefined {
	const path = join(home, "workers", "pool.json");
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) return;
	if (!stat.isFile()) throw new Error("Invalid worker pool metadata file");
	const data = JSON.parse(readFileSync(path, "utf8"));
	if (!Number.isInteger(data?.count) || data.count < 1 || data.count > 8)
		throw new Error("Invalid worker pool metadata");
	if (
		data.databases !== undefined &&
		(!Array.isArray(data.databases) ||
			data.databases.length !== data.count ||
			new Set(data.databases).size !== data.count ||
			data.databases.some((id: unknown) => typeof id !== "string" || !id))
	)
		throw new Error("Invalid worker database identities");
	return data;
}

/** Read under the gateway lock. Never silently omit existing databases on a restart or a mode change. */
export function workerCount(config: GatewayConfig, mode: string) {
	const recorded = manifest(config.home);
	const previous = recorded?.count ?? 1;
	const count = config.workers ?? previous;
	if (!Number.isInteger(count) || count < 1 || count > 8) throw new Error("ARGONIUM_WORKERS must be from 1 to 8");
	if (count < previous)
		throw new Error(`Cannot omit existing worker databases. Set ARGONIUM_WORKERS=${previous} or higher.`);
	if (count > 1 && mode !== "worker") throw new Error("Multiple databases require ARGONIUM_EXECUTION=worker.");
	if (existsSync(join(config.home, "workers"))) {
		for (let slot = count; slot < 8; slot++) {
			if (existsSync(join(storage(config.home, slot), "argonium.sqlite")))
				throw new Error(`Unlisted worker database in slot ${slot}. Check workers/pool.json before starting.`);
		}
	}
	if (recorded) for (let slot = 0; slot < previous; slot++) checkDatabase(storage(config.home, slot));
	return count;
}

function storage(home: string, slot: number) {
	return slot === 0 ? home : join(home, "workers", String(slot));
}

/** Check again before an automatic restart. Opening a missing SQLite file would issue old ids again. */
export function checkDatabase(directory: string) {
	const db = join(directory, "argonium.sqlite");
	const stat = lstatSync(db, { throwIfNoEntry: false });
	if (!stat) throw new Error(`Missing worker database: ${db}`);
	if (!stat.isFile() || stat.nlink !== 1 || stat.size === 0) throw new Error(`Invalid worker database: ${db}`);
}

export function prepareWorkers(home: string, count: number) {
	const root = join(home, "workers");
	const prepare = (path: string) => {
		mkdirSync(path, { recursive: true, mode: 0o700 });
		if (!lstatSync(path).isDirectory()) throw new Error(`Worker storage must be a directory: ${path}`);
	};
	if (count > 1) prepare(root);
	const recorded = manifest(home);
	const slots = Array.from({ length: count }, (_, slot) => {
		const path = storage(home, slot);
		if (slot) prepare(path);
		const existing =
			slot < (recorded?.count ?? 0) || !!lstatSync(join(path, "argonium.sqlite"), { throwIfNoEntry: false });
		if (count > 1 && existing) checkDatabase(path);
		return { slot, count, storage: path, existing, databaseId: recorded?.databases?.[slot] };
	});
	return {
		slots,
		// Commit only after every database has opened. No client can create sessions before this point.
		commit(databases: (string | undefined)[]) {
			if (count === 1) return;
			if (databases.length !== count || databases.some((id) => !id) || new Set(databases).size !== count)
				throw new Error("Missing or duplicate worker database identity");
			const file = join(root, "pool.json");
			const temp = `${file}.${process.pid}.tmp`;
			writeFileSync(temp, JSON.stringify({ count, databases }), { mode: 0o600, flush: true });
			renameSync(temp, file);
		},
	};
}
