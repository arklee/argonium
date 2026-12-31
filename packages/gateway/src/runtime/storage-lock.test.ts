import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { acquireStorageLock } from "./storage-lock.ts";

let temp: string;
let home: string;
beforeEach(() => {
	temp = mkdtempSync(join(tmpdir(), "argonium-storage-lock-"));
	home = join(temp, "home");
	mkdirSync(home);
});
afterEach(() => {
	rmSync(temp, { recursive: true, force: true });
});

test("aliases share a lock but independent homes can run side by side", async () => {
	const alias = join(temp, "alias");
	symlinkSync(home, alias, "junction");
	const release = await acquireStorageLock(home);
	try {
		await expect(acquireStorageLock(alias)).rejects.toThrow(/timed out waiting for .*storage lock/i);
		const other = join(temp, "independent");
		mkdirSync(other);
		const releaseOther = await acquireStorageLock(other);
		await releaseOther();
	} finally {
		await Promise.all([release(), release()]);
	}
	const again = await acquireStorageLock(alias);
	await again();
});

test("a replacement can take over during graceful shutdown", async () => {
	const release = await acquireStorageLock(home);
	const next = acquireStorageLock(home);
	let leaving = false;
	const timer = setTimeout(() => {
		leaving = true;
		void release();
	}, 100);
	try {
		const releaseNext = await next;
		await releaseNext();
		expect(leaving).toBe(true);
	} finally {
		clearTimeout(timer);
		await release();
	}
});

test("another process excludes us until it dies, even without cleanup", async () => {
	const module = fileURLToPath(new URL("./storage-lock.ts", import.meta.url));
	const script = `
		import { acquireStorageLock } from ${JSON.stringify(module)};
		await acquireStorageLock(process.cwd());
		console.log("locked");
		setTimeout(() => process.exit(2), 10000);
	`;
	const child = spawn(process.execPath, ["--no-env-file", "-e", script], {
		cwd: home,
		stdio: ["ignore", "pipe", "inherit"],
	});
	const exited = once(child, "exit");
	try {
		const [ready] = await once(child.stdout, "data", { signal: AbortSignal.timeout(3000) });
		expect(String(ready).trim()).toBe("locked");
		await expect(acquireStorageLock(home)).rejects.toThrow(/timed out waiting for .*storage lock/i);
	} finally {
		child.kill("SIGKILL");
		await exited;
	}
	const restart = await acquireStorageLock(home);
	await restart();
}, 10_000);
