/**
 * bun --no-env-file packages/gateway/scripts/measure-sessions.ts [--sessions 1000] [--turns 100]
 * One long conversation, one turn in each other session. Fresh processes, warm filesystem cache.
 * Measures registry calls, not protocol serialization or client rendering. Only the last sample forces GC.
 */
import { deepStrictEqual, strictEqual } from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { SessionRegistry } from "../src/sessions.ts";

declare const Bun: { gc(force: boolean): void };

const { values } = parseArgs({
	options: {
		sessions: { type: "string", default: "20" },
		turns: { type: "string", default: "10" },
	},
});
const sessions = Number(values.sessions);
const turns = Number(values.turns);
for (const n of [sessions, turns]) {
	if (!Number.isSafeInteger(n) || n < 1) throw new Error("Expected positive integer --sessions and --turns");
}

const elapsed = (start: number) => Number((performance.now() - start).toFixed(4));
function memory() {
	const { rss, heapUsed } = process.memoryUsage();
	return { rssMiB: +(rss / 2 ** 20).toFixed(1), heapMiB: +(heapUsed / 2 ** 20).toFixed(1) };
}

async function seed(registry: SessionRegistry) {
	const start = performance.now();
	for (let i = 0; i < sessions; i++) {
		const session = await registry.create(process.cwd());
		for (let j = 0; j < (i === 0 ? turns : 1); j++) {
			await registry.prompt(session.id, `bench-${i}-${j}`, `Session ${i} turn ${j}`, false);
			const deadline = Date.now() + 30_000;
			while (session.running || session.state.items.filter((item) => item.kind === "assistant").length <= j) {
				if (Date.now() > deadline) throw new Error(`Timed out: session ${i} turn ${j}`);
				await sleep(5);
			}
			if (session.state.lastRunOutcome !== "completed") {
				const last = session.state.items.at(-1);
				throw new Error(
					`session ${i} turn ${j}: ${last?.kind === "assistant" ? last.errorMessage : JSON.stringify(session.state.diagnostics)}`,
				);
			}
		}
	}
	console.log(JSON.stringify({ sessions, turns, seedMs: elapsed(start) }));
}

async function measure(registry: SessionRegistry) {
	async function list(phase: string) {
		const start = performance.now();
		const rows = await registry.list();
		const listMs = elapsed(start);
		const loaded = rows.filter((row) => row.loaded).length;
		const completed = rows.filter((row) => !row.running && row.lastRunOutcome === "completed").length;
		console.log(JSON.stringify({ phase, listMs, loaded, listed: rows.length, completed, ...memory() }));
		strictEqual(rows.length, sessions);
		strictEqual(completed, sessions, `${phase}: missing completed outcomes`);
		return rows;
	}
	const rows = await list("restart");
	strictEqual(
		rows.some((row) => row.loaded),
		false,
	);
	const long = rows.find((row) => row.firstMessage === "Session 0 turn 0")!;
	strictEqual(long.messageCount, turns);
	const open = async (id: string) => (await registry.open(id, true)).snapshot(true);
	const start = performance.now();
	const first = await open(long.sessionId);
	const firstOpenMs = elapsed(start);
	const mounted = await registry.open(long.sessionId);
	const visible = first.state.items.filter((item) => item.kind === "assistant").length;
	strictEqual(visible, Math.min(turns, 80));
	strictEqual(mounted.userMessages().count, turns);
	let cursor = first.state.history;
	const ids = first.state.items.map((item) => item.entryId);
	let count = visible;
	let pages = 1;
	const pageStart = performance.now();
	while (cursor) {
		const earlier = await mounted.earlier(cursor);
		ids.unshift(...earlier.items.map((item) => item.entryId));
		count += earlier.items.filter((item) => item.kind === "assistant").length;
		cursor = earlier.history;
		pages++;
	}
	strictEqual(count, turns);
	console.log(
		JSON.stringify({
			visible,
			pages,
			earlierMs: elapsed(pageStart),
			firstBytes: Buffer.byteLength(JSON.stringify(first)),
			watchedEntries: mounted.view.entries.length,
		}),
	);
	const repeat = performance.now();
	for (let i = 0; i < 100; i++) await open(long.sessionId);
	console.log(JSON.stringify({ firstOpenMs, repeat100Ms: elapsed(repeat) }));
	strictEqual((await list("one")).filter((row) => row.loaded).length, 1);
	const all = performance.now();
	for (const row of rows) strictEqual((await open(row.sessionId)).state.lastRunOutcome, "completed");
	console.log(JSON.stringify({ openAllMs: elapsed(all) }));
	strictEqual((await list("all")).filter((row) => row.loaded).length, sessions);
	await registry.flush();
	await registry.trim(new Set([long.sessionId]), Date.now() + 6 * 60_000);
	const warm = (await list("trim")).filter((row) => row.loaded);
	strictEqual(warm.length, 1);
	strictEqual(warm[0]?.sessionId, long.sessionId);
	// Unreachable transcripts need not show up as a smaller heap or RSS at detach time.
	await sleep(0);
	Bun.gc(true);
	console.log(JSON.stringify({ phase: "afterGC", ...memory() }));
	const legacy = performance.now();
	const full = (await registry.complete(long.sessionId)).snapshot();
	const expandMs = elapsed(legacy);
	deepStrictEqual(
		ids,
		full.state.items.map((item) => item.entryId),
	);
	strictEqual(full.state.history, undefined);
	console.log(JSON.stringify({ expandMs, fullBytes: Buffer.byteLength(JSON.stringify(full)) }));
}

async function worker(phase: string) {
	strictEqual(process.env.ARGONIUM_HOME, join(process.cwd(), "gateway"));
	strictEqual(process.env.ARGONIUM_FAUX, "1");
	const { loadConfig } = await import("../src/config.ts");
	const { startGateway } = await import("../src/gateway.ts");
	const start = performance.now();
	const gateway = await startGateway(loadConfig());
	try {
		strictEqual(gateway.model, "faux/faux-1");
		if (phase === "seed") await seed(gateway.registry);
		else {
			const startGatewayMs = elapsed(start);
			const spawnToListenMs = Date.now() - Number(process.env.BENCH_START);
			console.log(JSON.stringify({ spawnToListenMs, startGatewayMs, ...memory() }));
			await measure(gateway.registry);
		}
	} finally {
		await gateway.close();
	}
}

async function run() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "argonium-sessions-")));
	let interrupted = false;
	let child: ReturnType<typeof spawn> | undefined;
	const stop = () => {
		interrupted = true;
		child?.kill("SIGKILL");
	};
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
	try {
		for (const phase of ["seed", "measure"]) {
			const args = ["--no-install", "--no-env-file", fileURLToPath(import.meta.url), ...process.argv.slice(2)];
			child = spawn(process.execPath, args, {
				cwd: root,
				stdio: ["ignore", "inherit", "inherit", "ipc"],
				env: {
					ARGONIUM_SESSION_BENCH: phase,
					BENCH_START: String(Date.now()),
					PATH: process.env.PATH,
					SystemRoot: process.env.SystemRoot,
					HOME: root,
					USERPROFILE: root,
					TMPDIR: root,
					TEMP: root,
					TMP: root,
					ARGONIUM_HOME: join(root, "gateway"),
					ARGONIUM_CWD: root,
					ARGONIUM_HOST: "127.0.0.1",
					ARGONIUM_PORT: "0",
					ARGONIUM_SANDBOX: "off",
					ARGONIUM_EXTERNAL_AGENTS: "off",
					ARGONIUM_FAUX: "1",
					ARGONIUM_FAUX_TPS: "1000000",
				},
			});
			const [code] = await once(child, "exit");
			if (interrupted || code !== 0) throw new Error(`${phase} failed (${child.signalCode ?? code})`);
		}
	} finally {
		process.off("SIGINT", stop);
		process.off("SIGTERM", stop);
		rmSync(root, { recursive: true, force: true, maxRetries: 3 });
	}
}

if (process.send && process.env.ARGONIUM_SESSION_BENCH) {
	await worker(process.env.ARGONIUM_SESSION_BENCH);
	process.exit(0);
} else await run();
