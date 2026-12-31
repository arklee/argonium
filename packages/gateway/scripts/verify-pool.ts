/** Real worker crashes with Chord and direct mirrors, a legacy socket and a project-scoped member. Uses only temporary data. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import {
	PROTOCOL_VERSION,
	SessionMirror,
	type SessionSummary,
	type SharedView,
	WebSocketAgentClient,
	type WorkerStatus,
} from "@argonium/shared";
import WebSocket from "ws";
import { acquireStorageLock } from "../src/runtime/storage-lock.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "argonium-pool-")));
const primary = join(root, "primary");
const secondary = join(root, "secondary");
const token = randomUUID();
// Windows PowerShell 5 redirects echo to UTF-16. Write the same UTF-8 bytes in either Windows shell.
const appendCommand =
	process.platform === "win32"
		? `!bun -e "require('node:fs').appendFileSync('runs.txt','approved')"`
		: "!echo approved >> runs.txt";
const executable = process.env.ARGONIUM_VERIFY_EXECUTABLE;
const entry = process.env.ARGONIUM_VERIFY_BUNDLE ?? join(import.meta.dirname, "../src/main.ts");

const instance = (client: WebSocketAgentClient) =>
	client.connection.status === "connected" ? client.connection.instanceId : undefined;
const worker = (client: WebSocketAgentClient, slot: number) =>
	client.connection.status === "connected" ? client.connection.workers?.find((w) => w.slot === slot) : undefined;

function pool(count?: number) {
	const env = {
		PATH: process.env.PATH,
		HOME: root,
		USERPROFILE: root,
		SystemRoot: process.env.SystemRoot,
		ProgramFiles: process.env.ProgramFiles,
		COMSPEC: process.env.COMSPEC,
		TMPDIR: process.env.TMPDIR,
		TMP: process.env.TMP,
		TEMP: process.env.TEMP,
		ARGONIUM_HOME: join(root, "home"),
		ARGONIUM_CWD: primary,
		ARGONIUM_HOST: "127.0.0.1",
		ARGONIUM_PORT: "0",
		ARGONIUM_TOKEN: token,
		ARGONIUM_DESKTOP_STDIN: "1",
		ARGONIUM_EXECUTION: "worker",
		...(count === undefined ? {} : { ARGONIUM_WORKERS: String(count) }),
		ARGONIUM_EXTERNAL_AGENTS: "off",
		ARGONIUM_SANDBOX: "off",
		ARGONIUM_FAUX: "1",
		ARGONIUM_FAUX_TPS: "800",
	};
	const gateway = spawn(
		executable ?? process.execPath,
		executable ? ["serve"] : ["--no-install", "--no-env-file", entry, "serve"],
		{
			cwd: join(import.meta.dirname, ".."),
			env,
			stdio: ["pipe", "ignore", "pipe", "ipc"],
		},
	);
	let port = 0;
	let stderr = "";
	let failure: Error | undefined;
	const clients: WebSocketAgentClient[] = [];
	const workers = new Map<number, number>();
	const starts: number[] = [];
	gateway.once("error", (error) => {
		failure = error;
	});
	gateway.stderr!.on("data", (data) => {
		stderr = (stderr + data).slice(-16384);
		if (process.env.VERBOSE) process.stderr.write(data);
	});
	gateway.on(
		"message",
		({ type, slot, pid, port: listening }: { type: string; slot: number; pid: number; port: number }) => {
			if (type === "gateway-ready") port = listening;
			if (type !== "worker-ready") return;
			if (
				!Number.isInteger(slot) ||
				slot < 0 ||
				slot >= (count ?? 2) ||
				!Number.isSafeInteger(pid) ||
				pid <= 1 ||
				pid === gateway.pid ||
				pid === process.pid
			) {
				failure = new Error("Invalid worker slot or PID");
				return;
			}
			workers.set(slot, pid);
			starts.push(slot);
		},
	);
	async function until(label: string, done: () => boolean) {
		const deadline = Date.now() + 30_000;
		for (;;) {
			if (failure) throw failure;
			if (gateway.exitCode !== null || gateway.signalCode !== null) throw new Error(`Gateway exited during ${label}`);
			if (done()) return;
			if (Date.now() > deadline) throw new Error(`Timed out during ${label}. Run with VERBOSE=1 for details.`);
			await sleep(30);
		}
	}
	async function connect(name: string, credential: string = token, chord = true) {
		await until("pool startup", () => !!port && workers.size === (count ?? 2));
		assert.equal(new Set(workers.values()).size, workers.size);
		const client = new WebSocketAgentClient({
			url: `ws://127.0.0.1:${port}`,
			token: credential,
			clientName: name,
			requestTimeoutMs: 10_000,
			loadSync: chord ? () => import("@argonium/shared/chord") : undefined,
			WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
		});
		clients.push(client);
		let sessions: SessionSummary[] | undefined;
		let shared: SharedView | undefined;
		let stop: (() => void) | undefined;
		client.onConnectionChange((state) => {
			stop?.();
			stop = undefined;
			sessions = undefined;
			shared = undefined;
			if (state.status !== "connected" || !chord) return;
			if (!client.sync) {
				failure = new Error(`${name} did not negotiate Chord`);
				return;
			}
			if (credential === token)
				stop = client.sync.onSessions((value) => {
					sessions = value;
				});
			else
				stop = client.sync.onShared((value) => {
					shared = value;
				});
		});
		await until(`${name} connected`, () => !!instance(client));
		return { client, sessions: () => sessions, shared: () => shared };
	}
	function control(credential: string = token) {
		const client = new WebSocketAgentClient({
			url: `ws://127.0.0.1:${port}`,
			token: credential,
			clientName: "Monitor",
			workerControl: true,
			requestTimeoutMs: 5000,
			WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
		});
		clients.push(client);
		return client;
	}
	async function cliStatus() {
		const cli = process.env.ARGONIUM_VERIFY_BUNDLE ?? join(import.meta.dirname, "../src/cli.ts");
		const prefix = executable ? [] : ["--no-install", "--no-env-file", cli];
		const { stdout } = await promisify(execFile)(executable ?? process.execPath, [...prefix, "workers", "--json"], {
			env: { ...env, ARGONIUM_PORT: String(port) },
			timeout: 15000,
		});
		return JSON.parse(stdout).workers as WorkerStatus[];
	}
	async function close() {
		for (const client of clients) client.close();
		if (!gateway.pid || gateway.exitCode !== null || gateway.signalCode !== null) return;
		const exited = once(gateway, "exit");
		const timer = setTimeout(() => gateway.kill("SIGKILL"), 12_000);
		try {
			// Use the desktop lifeline on all platforms. SIGTERM forcibly exits a Windows process.
			gateway.stdin!.end();
			const [status] = await exited;
			assert.equal(status, 0);
			for (const pid of workers.values()) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
		} finally {
			clearTimeout(timer);
		}
	}
	return {
		workers,
		starts,
		until,
		connect,
		control,
		cliStatus,
		close,
		async refused(pattern: RegExp) {
			try {
				const [status] = await once(gateway, "exit", { signal: AbortSignal.timeout(30000) });
				assert.notEqual(status, 0);
				assert.equal(port, 0);
				assert.match(stderr, pattern);
			} finally {
				await close();
			}
		},
		health: async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).status,
		async legacy() {
			// An old client cannot distinguish a new worker from the previous writer.
			const socket = new WebSocket(`ws://127.0.0.1:${port}`);
			const signal = AbortSignal.timeout(5_000);
			await once(socket, "open", { signal });
			const welcome = once(socket, "message", { signal });
			socket.send(JSON.stringify({ kind: "hello", clientName: "Legacy", token, protocolVersion: PROTOCOL_VERSION }));
			const frame = JSON.parse(String((await welcome)[0]));
			assert.equal(frame.kind, "welcome");
			assert.equal(frame.workers, undefined);
			let closed: number | undefined;
			socket.once("close", (code) => {
				closed = code;
			});
			return () => closed;
		},
		async pair(owner: WebSocketAgentClient, own = false) {
			const { code } = await owner.request("devices.createPairing", {
				...(own ? { name: "Other device" } : { newUser: { name: "Reader", projects: [secondary] } }),
			});
			const response = await fetch(`http://127.0.0.1:${port}/pair`, { method: "POST", body: JSON.stringify({ code }) });
			assert(response.ok);
			const paired = (await response.json()) as { token: string };
			assert(paired.token && paired.token !== token);
			return paired.token;
		},
	};
}

async function originalSession() {
	const { connect, close } = pool(1);
	try {
		const { client } = await connect("Single");
		const session = await new SessionMirror(client).create({ cwd: primary });
		assert(session.sessionPath);
		return session.sessionPath;
	} finally {
		await close();
	}
}

async function exercise(original: string) {
	const { connect, control, pair, workers, starts, until, close, legacy, health } = pool(2);
	try {
		const [a, b, plain] = await Promise.all([connect("A"), connect("B"), connect("Direct", token, false)]);
		const full = new SessionMirror(a.client);
		const paged = new SessionMirror(b.client, { paged: true });
		const direct = new SessionMirror(plain.client);
		const first = await full.open(original);
		assert.equal(first.sessionPath, original);
		const second = await paged.create({ cwd: secondary });
		assert.match(first.sessionId, /^c/);
		assert.match(second.sessionId, /^w1-c/);
		assert(first.sessionPath && second.sessionPath);
		const drafts = await a.client.request("sessions.list", { includeEmptyId: second.sessionId });
		assert.deepEqual(
			drafts.sessions.map((item) => item.sessionId),
			[second.sessionId],
		);
		await Promise.all([
			paged.open(first.sessionPath),
			full.open(second.sessionPath),
			direct.open(first.sessionPath),
			direct.open(second.sessionPath),
		]);
		const ids = [first.sessionId, second.sessionId];
		const mirrors = [full, paged, direct];
		const listed = () =>
			[a, b].every(({ sessions }) => {
				const list = sessions();
				return list?.length === 2 && ids.every((id) => list.some((s) => s.sessionId === id));
			});
		const prompts = ids.map((sessionId, i) => ({ sessionId, clientMessageId: randomUUID(), text: `Project ${i}` }));
		await Promise.all(prompts.map((prompt) => a.client.request("sessions.prompt", prompt)));
		await until(
			"simultaneous responses and merged subscriptions",
			() =>
				listed() &&
				mirrors.every((mirror) =>
					prompts.every(({ sessionId, text }) => {
						const state = mirror.get(sessionId);
						return state?.status === "idle" && state.items.some((item) => item.kind === "user" && item.text === text);
					}),
				),
		);
		for (const defaultPermissionMode of ["read-only", "workspace-write"] as const) {
			await a.client.request("settings.update", { defaultPermissionMode });
			await until("permission changes on both workers", () =>
				mirrors.every((mirror) => ids.every((id) => mirror.get(id)?.permissionMode === defaultPermissionMode)),
			);
		}
		const { sessions } = await b.client.request("sessions.list", {});
		assert.deepEqual(sessions.map((s) => s.sessionId).sort(), ids);
		assert(sessions[0]!.modifiedAt >= sessions[1]!.modifiedAt);
		const { projects } = await b.client.request("projects.list", {});
		for (const cwd of [primary, secondary]) assert.equal(projects.filter((project) => project.cwd === cwd).length, 1);
		await a.client.request("sessions.setPinned", { sessionPath: second.sessionPath, pinned: true });
		console.log("PASS  Independent Worker processes, full and paged mirrors, merged session and project lists");

		for (const sessionId of ids) {
			await a.client.request("sessions.sharePreview", { sessionId });
			await a.client.request("sessions.setShared", { sessionId, shared: true });
		}
		const credential = await pair(a.client);
		const member = await connect("Reader", credential);
		const ownerDevice = await pair(a.client, true);
		const monitor = control();
		for (const auth of [credential, ownerDevice]) {
			await assert.rejects(control(auth).request("workers.status", {}), { code: "unauthorized" });
		}
		for (const client of [a.client, member.client])
			await assert.rejects(client.request("workers.status", {}), { code: "forbidden" });
		await assert.rejects(monitor.request("sessions.list", {}), { code: "forbidden" });
		const initial = (await monitor.request("workers.status", {})).workers;
		assert.deepEqual(
			initial.map((w) => w.pid),
			[workers.get(0), workers.get(1)],
		);
		assert.deepEqual(Object.keys(worker(a.client, 0)!).sort(), ["generation", "ready", "slot"]);
		await assert.rejects(monitor.request("workers.retry", { slot: -1, generation: "invalid", attempt: 1 }), {
			code: "bad_request",
		});
		assert.equal(
			(await monitor.request("workers.retry", { slot: 1, generation: initial[1]!.generation, attempt: 1 })).accepted,
			false,
		);
		console.log("PASS  Dedicated owner-only worker management, no paired-device access or public PIDs");
		const isolated = () =>
			member.shared()?.sessions.length === 1 && member.shared()?.detail?.sessionId === second.sessionId;
		await until("project-scoped sharing", isolated);
		const visible = await member.client.request("collaboration.list", {});
		assert.deepEqual(visible.sessions, member.shared()?.sessions);
		assert(!("modifiedAt" in visible.sessions[0]!));
		await assert.rejects(member.client.request("collaboration.read", { sessionId: first.sessionId }), {
			code: "forbidden",
		});
		assert.equal(member.shared()?.detail?.messages[0]?.text, prompts[1]!.text);

		const sessionId = second.sessionId;
		const command = { sessionId, clientMessageId: randomUUID(), text: appendCommand };
		await b.client.request("sessions.prompt", command);
		const waiting = () => mirrors.every((mirror) => mirror.get(sessionId)?.pendingInteractions.length === 1);
		await until("secondary approval", waiting);
		const interactionId = full.get(sessionId)!.pendingInteractions[0]!.id;
		assert.equal(starts.length, 2);
		const owners = [a.client, b.client, plain.client];
		const clients = [...owners, member.client];
		const before = instance(a.client);
		const subscriptions = clients.map((client) => client.sync);
		const transitions: string[] = [];
		for (const client of clients) client.onConnectionChange((state) => transitions.push(state.status));
		assert(member.client.connection.status === "connected" && !member.client.connection.workers);
		assert(owners.every((client) => ids.every((_, slot) => worker(client, slot)?.ready)));
		async function crash(slot: 0 | 1) {
			const legacyCloseCode = await legacy();
			const oldStarts = starts.length;
			const survivor = workers.get(1 - slot)!;
			const victim = workers.get(slot)!;
			const affected = ids[slot]!;
			const healthy = ids[1 - slot]!;
			const generation = worker(a.client, slot)!.generation;
			const sibling = worker(a.client, 1 - slot)!;
			const stale = mirrors.map((mirror) => mirror.get(affected));
			let intact = mirrors.map((mirror) => mirror.get(healthy));
			// Hold the replacement at Chord's storage lock until all degraded-mode checks finish.
			const lock = acquireStorageLock(slot ? join(root, "home", "workers", "1") : join(root, "home"));
			process.kill(victim, "SIGKILL");
			const release = await lock;
			let late: Awaited<ReturnType<typeof connect>>;
			try {
				await until(
					`slot ${slot} unavailable`,
					() =>
						legacyCloseCode() !== undefined &&
						owners.every((client) => worker(client, slot)?.ready === false) &&
						mirrors.every((mirror) => mirror.isSyncing(affected)),
				);
				assert.equal(legacyCloseCode(), 1012);
				assert.equal(await health(), 503);
				for (const [i, mirror] of mirrors.entries()) {
					assert.equal(mirror.get(affected), stale[i]);
					assert.equal(mirror.get(healthy), intact[i]);
					assert(!mirror.isSyncing(healthy));
				}
				await assert.rejects(a.client.request("sessions.rename", { sessionId: affected, name: "Must not apply" }), {
					code: "unavailable",
				});
				late = await connect("Joined during recovery");
				late.client.onConnectionChange((state) => transitions.push(state.status));
				assert.equal(instance(late.client), before);
				assert.equal(worker(late.client, slot)?.ready, false);
				const list = await late.client.request("sessions.list", {});
				assert.deepEqual(list.sessions.map((s) => s.sessionId).sort(), ids);
				const { projects } = await late.client.request("projects.list", {});
				for (const cwd of [primary, secondary]) assert(projects.some((project) => project.cwd === cwd));
				await until("cached and live summaries during recovery", () => late.sessions()?.length === 2 && listed());
				if (slot === 1) {
					await until("withdraw unavailable transcript", () => member.shared()?.unavailable === true);
					assert.deepEqual(member.shared(), { sessions: [], detail: null, unavailable: true });
					await assert.rejects(full.create({ cwd: secondary }), { code: "unavailable" });
					const text = "During worker recovery";
					await late.client.request("sessions.prompt", { sessionId: healthy, clientMessageId: randomUUID(), text });
					await until("healthy prompt during recovery", () =>
						mirrors.every((mirror) => {
							const state = mirror.get(healthy);
							return state?.status === "idle" && state.items.some((item) => item.kind === "user" && item.text === text);
						}),
					);
				} else {
					const name = "Approval still pending";
					await late.client.request("sessions.rename", { sessionId: healthy, name });
					await until(
						"live authorized updates during recovery",
						() =>
							isolated() &&
							member.shared()?.detail?.title === name &&
							[a, b, late].every(({ sessions }) => sessions()?.some((s) => s.sessionId === healthy && s.name === name)),
					);
					assert(waiting());
					await a.client.request("sessions.prompt", command);
					const reply = await b.client.request("interactions.respond", {
						sessionId,
						interactionId,
						response: { decision: "allow" },
					});
					assert(reply.accepted);
					await until("approval applied once", () =>
						mirrors.every((mirror) => mirror.get(sessionId)?.status === "idle"),
					);
					assert.equal(readFileSync(join(secondary, "runs.txt"), "utf8").trim(), "approved");
					assert((await late.client.request("models.list", {})).models.length > 0);
					const file = await late.client.request("fs.readFile", { cwd: secondary, target: "runs.txt" });
					assert("kind" in file && file.kind === "text" && file.text?.trim() === "approved");
					const draft = await late.client.request("sessions.create", { cwd: secondary });
					assert.match(draft.state.sessionId, /^w1-c/);
					for (const cwd of [primary, root])
						await assert.rejects(late.client.request("sessions.create", { cwd }), { code: "unavailable" });
					await assert.rejects(late.client.request("sessions.create", { folderless: true }), { code: "unavailable" });
					await assert.rejects(member.client.request("fs.readFile", { cwd: secondary, target: "runs.txt" }), {
						code: "forbidden",
					});
					await assert.rejects(member.client.request("sessions.create", { cwd: secondary }), { code: "forbidden" });
				}
				intact = mirrors.map((mirror) => mirror.get(healthy));
			} finally {
				await release();
			}
			await until(`replacement of slot ${slot}`, () => workers.get(slot) !== victim);
			assert.equal(workers.get(1 - slot), survivor);
			assert.deepEqual(starts.slice(oldStarts), [slot]);
			process.kill(survivor, 0);
			await until(
				"automatic recovery of affected mirrors",
				() =>
					listed() &&
					isolated() &&
					(slot === 1 ? waiting() : mirrors.every((mirror) => mirror.get(sessionId)?.status === "idle")) &&
					worker(late.client, slot)?.ready === true &&
					late.sessions()?.length === 2 &&
					mirrors.every(
						(mirror, i) => !!mirror.get(affected) && mirror.get(affected) !== stale[i] && !mirror.isSyncing(affected),
					),
			);
			assert.equal(await health(), 200);
			const status = (await monitor.request("workers.status", {})).workers[slot]!;
			assert.equal(status.phase, "ready");
			assert.equal(status.restarts, 1);
			assert.equal(status.pid, workers.get(slot));
			assert.equal(status.generation, worker(a.client, slot)?.generation);
			const restored = await late.client.request("sessions.list", {});
			assert(!restored.sessions.some((session) => session.name === "Must not apply"));
			await assert.rejects(member.client.request("collaboration.read", { sessionId: first.sessionId }), {
				code: "forbidden",
			});
			assert.deepEqual(transitions, []);
			for (const [i, client] of clients.entries()) {
				assert.equal(instance(client), before);
				assert.equal(client.sync, subscriptions[i]);
			}
			for (const client of [...owners, late.client]) {
				assert(worker(client, slot)?.ready);
				assert.notEqual(worker(client, slot)?.generation, generation);
				assert.deepEqual(worker(client, 1 - slot), sibling);
			}
			late.client.close();
			for (const [i, mirror] of mirrors.entries()) {
				assert.equal(mirror.get(healthy), intact[i]);
				if (slot === 1) assert.equal(mirror.get(sessionId)!.pendingInteractions[0]!.id, interactionId);
				else assert.equal(mirror.get(sessionId)!.pendingInteractions.length, 0);
			}
		}
		// First restore a pending approval from Durable, then resolve it while the other worker is down.
		await crash(1);
		await crash(0);
		await b.client.request("sessions.rename", { sessionId: first.sessionId, name: "Survived" });
		await until(
			"updates from surviving Worker",
			() => !!a.sessions()?.some((s) => s.sessionId === first.sessionId && s.name === "Survived"),
		);
		console.log("PASS  Healthy writes, new logins and selective mirror recovery without reconnecting modern clients");
		return { first: first.sessionPath, second: second.sessionPath, credential };
	} finally {
		await close();
	}
}

try {
	mkdirSync(primary);
	mkdirSync(secondary);
	const { first, second, credential } = await exercise(await originalSession());
	// A healthy SQLite file with the right prefix can still be an unrelated database.
	const rootDir = join(root, "home", "workers");
	const file = join(rootDir, "pool.json");
	const manifest = JSON.parse(readFileSync(file, "utf8"));
	assert.equal(new Set(manifest.databases).size, 2);
	const mismatched = { count: 2, databases: [manifest.databases[0], randomUUID()] };
	writeFileSync(file, JSON.stringify(mismatched));
	await pool().refused(/Unexpected database for worker 1/);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), mismatched);
	// Simulate a count-only manifest from the first multi-worker build.
	writeFileSync(file, JSON.stringify({ count: 2 }));
	// Discover the existing databases from pool metadata without an explicit process count.
	const { connect, close, until, health, workers, starts, control, cliStatus } = pool();
	try {
		const owner = await connect("Returned");
		const mirror = new SessionMirror(owner.client);
		const [a, b] = await Promise.all([mirror.open(first), mirror.open(second)]);
		assert.equal(a.cwd, primary);
		assert.equal(b.cwd, secondary);
		assert.deepEqual(
			a.items.filter((item) => item.kind === "user").map((item) => item.text),
			["Project 0", "During worker recovery"],
		);
		assert.deepEqual(
			b.items.filter((item) => item.kind === "user").map((item) => item.text),
			["Project 1", appendCommand],
		);
		assert(owner.sessions()?.some((s) => s.sessionId === b.sessionId && s.pinnedAt));
		const reader = await connect("Reader", credential);
		await until("member subscription after restart", () => reader.shared()?.detail?.sessionId === b.sessionId);
		const added = await mirror.create({ cwd: secondary });
		assert.match(added.sessionId, /^w1-c/);
		assert.notEqual(added.sessionId, b.sessionId);

		// Block both replacements on Chord's locks. A new CLI connection must still work.
		const locks = [acquireStorageLock(join(root, "home")), acquireStorageLock(join(rootDir, "1"))];
		for (const pid of workers.values()) process.kill(pid, "SIGKILL");
		const releases = await Promise.all(locks);
		try {
			await until("pool offline", () => [0, 1].every((slot) => worker(owner.client, slot)?.ready === false));
			assert.equal(await health(), 503);
			const statuses = await cliStatus();
			assert.equal(statuses.length, 2);
			assert(statuses.every((w) => !w.ready && !w.pid));
			const monitor = control();
			const deadline = Date.now() + 20000;
			for (;;) {
				assert(Date.now() < deadline, "No failed restart entered backoff");
				const [worker] = (await monitor.request("workers.status", {})).workers;
				if (worker?.retryAt && worker.failures >= 2 && worker.retryAt - Date.now() > 100) {
					const ticket = { slot: 0, generation: worker.generation, attempt: worker.failures };
					const results = await Promise.all([
						monitor.request("workers.retry", ticket),
						monitor.request("workers.retry", ticket),
					]);
					assert.deepEqual(
						results.map((r) => r.accepted),
						[true, false],
					);
					break;
				}
				await sleep(30);
			}
		} finally {
			await Promise.all(releases.map((release) => release()));
		}
		await until("both workers restored", () => [0, 1].every((slot) => worker(owner.client, slot)?.ready));
		assert.equal(await health(), 200);
		assert.deepEqual(starts.slice(2).sort(), [0, 1]);
		console.log("PASS  Local CLI during total outage, duplicate retries start only one replacement");
	} finally {
		await close();
	}
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), manifest);
	console.log("PASS  Clean shutdown, durable histories in both databases, stable placement after Gateway restart");

	const expanded = pool(3);
	try {
		const owner = await expanded.connect("Expanded");
		const mirror = new SessionMirror(owner.client);
		const third = join(root, "third");
		mkdirSync(third);
		const [old, extra] = await Promise.all([mirror.open(second), mirror.create({ cwd: third })]);
		assert.equal(old.cwd, secondary);
		assert.match(extra.sessionId, /^w2-c/);
		const same = await mirror.create({ cwd: third });
		assert.match(same.sessionId, /^w2-c/);
		assert.notEqual(extra.sessionId, same.sessionId);
		const folderless = await mirror.create({ folderless: true });
		assert.match(folderless.sessionId, /^c/);
		await assert.rejects(mirror.create({ cwd: folderless.cwd }), { code: "bad_request" });
	} finally {
		await expanded.close();
	}
	console.log("PASS  Expansion to three workers preserves old paths and managed chat isolation");
	const expandedManifest = JSON.parse(readFileSync(file, "utf8"));
	assert.deepEqual(expandedManifest.databases.slice(0, 2), manifest.databases);
	assert.equal(new Set(expandedManifest.databases).size, 3);
	// Swap complete directories while stopped, including any SQLite sidecar files.
	renameSync(join(rootDir, "1"), join(rootDir, "temp"));
	renameSync(join(rootDir, "2"), join(rootDir, "1"));
	renameSync(join(rootDir, "temp"), join(rootDir, "2"));
	await pool(3).refused(/belongs to another slot/);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), expandedManifest);
	console.log("PASS  Durable database identities survive manifest upgrades and reject mismatched or swapped shards");
} finally {
	rmSync(root, { recursive: true, force: true });
}
