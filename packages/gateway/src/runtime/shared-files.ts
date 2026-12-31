import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/** An empty SQLite file provides a process lock with OS crash cleanup. Never open a shard's
 * Durable database for coordination. Keep the callback synchronous and limited to local file I/O. */
export function withSharedFileLock<T>(file: string, change: () => T): T {
	const lock = new DatabaseSync(`${file}.lock.sqlite`);
	try {
		lock.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
		const result = change();
		lock.exec("COMMIT");
		return result;
	} finally {
		lock.close();
	}
}

export function readSharedJson<T>(file: string, fallback: T): T {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
		throw error;
	}
}

/** Readers can see either complete revision while the writer holds its lock. */
export function writeSharedJson(file: string, value: unknown): void {
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(value, null, "\t"), { mode: 0o600 });
	renameSync(temp, file);
}
