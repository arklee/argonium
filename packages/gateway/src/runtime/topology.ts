import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GatewayConfig } from "../config.ts";

/** Read under the gateway lock. Never silently omit existing databases on a restart or a mode change. */
export function workerCount(config: GatewayConfig, mode: string) {
	const path = join(config.home, "workers", "pool.json");
	const recorded = existsSync(path);
	const previous = recorded ? JSON.parse(readFileSync(path, "utf8"))?.count : 1;
	if (!Number.isInteger(previous) || previous < 1 || previous > 8) throw new Error("Invalid worker pool metadata");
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
	const slots = Array.from({ length: count }, (_, slot) => {
		const path = storage(home, slot);
		if (slot) prepare(path);
		if (count > 1 && existsSync(join(path, "argonium.sqlite"))) checkDatabase(path);
		return { slot, count, storage: path };
	});
	return {
		slots,
		// Commit only after every database has opened. No client can create sessions before this point.
		commit() {
			if (count === 1) return;
			const file = join(root, "pool.json");
			const temp = `${file}.${process.pid}.tmp`;
			writeFileSync(temp, JSON.stringify({ count }), { mode: 0o600 });
			renameSync(temp, file);
		},
	};
}
