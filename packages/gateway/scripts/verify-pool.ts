/** Two real execution processes, two Chord mirrors and a project-scoped member. Uses only temporary data. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SessionMirror, type SessionSummary, type SharedView, WebSocketAgentClient } from "@argonium/shared";
import WebSocket from "ws";

const root = realpathSync(mkdtempSync(join(tmpdir(), "argonium-pool-")));
const primary = join(root, "primary");
const secondary = join(root, "secondary");
const token = randomUUID();
const executable = process.env.ARGONIUM_VERIFY_EXECUTABLE;
const entry = process.env.ARGONIUM_VERIFY_BUNDLE ?? join(import.meta.dirname, "../src/main.ts");

const instance = (client: WebSocketAgentClient) =>
	client.connection.status === "connected" ? client.connection.instanceId : undefined;

function pool(count?: number) {
	const gateway = spawn(
		executable ?? process.execPath,
		executable ? ["serve"] : ["--no-install", "--no-env-file", entry, "serve"],
		{
			cwd: join(import.meta.dirname, ".."),
			env: {
				PATH: process.env.PATH,
				HOME: root,
				USERPROFILE: root,
				SystemRoot: process.env.SystemRoot,
				COMSPEC: process.env.COMSPEC,
				TMPDIR: process.env.TMPDIR,
				TMP: process.env.TMP,
				TEMP: process.env.TEMP,
				ARGONIUM_HOME: join(root, "home"),
				ARGONIUM_CWD: primary,
				ARGONIUM_HOST: "127.0.0.1",
				ARGONIUM_PORT: "0",
				ARGONIUM_TOKEN: token,
				ARGONIUM_EXECUTION: "worker",
				...(count === undefined ? {} : { ARGONIUM_WORKERS: String(count) }),
				ARGONIUM_EXTERNAL_AGENTS: "off",
				ARGONIUM_SANDBOX: "off",
				ARGONIUM_FAUX: "1",
				ARGONIUM_FAUX_TPS: "800",
			},
			stdio: ["ignore", "ignore", "pipe", "ipc"],
		},
	);
	let port = 0;
	let failure: Error | undefined;
	const clients: WebSocketAgentClient[] = [];
	const workers = new Map<number, number>();
	const starts: number[] = [];
	gateway.once("error", (error) => {
		failure = error;
	});
	gateway.stderr!.on("data", (data) => {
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
	async function connect(name: string, credential: string = token) {
		await until("pool startup", () => !!port && workers.size === (count ?? 2));
		assert.equal(new Set(workers.values()).size, workers.size);
		const client = new WebSocketAgentClient({
			url: `ws://127.0.0.1:${port}`,
			token: credential,
			clientName: name,
			requestTimeoutMs: 10_000,
			loadSync: () => import("@argonium/shared/chord"),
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
			if (state.status !== "connected") return;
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
	async function close() {
		for (const client of clients) client.close();
		if (!gateway.pid || gateway.exitCode !== null || gateway.signalCode !== null) return;
		const exited = once(gateway, "exit");
		const timer = setTimeout(() => gateway.kill("SIGKILL"), 12_000);
		try {
			gateway.kill("SIGTERM");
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
		close,
		async pair(owner: WebSocketAgentClient) {
			const { code } = await owner.request("devices.createPairing", {
				newUser: { name: "Reader", projects: [secondary] },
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
	const { connect, pair, workers, starts, until, close } = pool(2);
	try {
		const [a, b] = await Promise.all([connect("A"), connect("B")]);
		const full = new SessionMirror(a.client);
		const paged = new SessionMirror(b.client, { paged: true });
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
		await Promise.all([paged.open(first.sessionPath), full.open(second.sessionPath)]);
		const ids = [first.sessionId, second.sessionId];
		const mirrors = [full, paged];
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
		const command = { sessionId, clientMessageId: randomUUID(), text: "!echo approved >> runs.txt" };
		await b.client.request("sessions.prompt", command);
		const waiting = () => mirrors.every((mirror) => mirror.get(sessionId)?.pendingInteractions.length === 1);
		await until("secondary approval", waiting);
		const interactionId = full.get(sessionId)!.pendingInteractions[0]!.id;
		assert.equal(starts.length, 2);
		async function crash(slot: 0 | 1) {
			const before = instance(a.client);
			const oldStarts = starts.length;
			const survivor = workers.get(1 - slot)!;
			const victim = workers.get(slot)!;
			const stale = mirrors.map((mirror) => ids.map((id) => mirror.get(id)));
			process.kill(victim, "SIGKILL");
			await until(`replacement of slot ${slot} and reconnect`, () => {
				const current = instance(a.client);
				return (
					workers.get(slot) !== victim &&
					!!current &&
					current !== before &&
					instance(b.client) === current &&
					instance(member.client) === current
				);
			});
			assert.equal(workers.get(1 - slot), survivor);
			assert.deepEqual(starts.slice(oldStarts), [slot]);
			process.kill(survivor, 0);
			await until(
				"automatic resubscription to both shards",
				() =>
					listed() &&
					isolated() &&
					waiting() &&
					mirrors.every((mirror, i) =>
						ids.every((id, j) => !!mirror.get(id) && mirror.get(id) !== stale[i]![j] && !mirror.isSyncing(id)),
					),
			);
			for (const mirror of mirrors) assert.equal(mirror.get(sessionId)!.pendingInteractions[0]!.id, interactionId);
		}
		// First restore a pending approval from Durable, then ensure it survives a sibling crash too.
		await crash(1);
		await crash(0);
		await a.client.request("sessions.prompt", command);
		const reply = await b.client.request("interactions.respond", {
			sessionId,
			interactionId,
			response: { decision: "allow" },
		});
		assert(reply.accepted);
		await until("approval applied once", () => mirrors.every((mirror) => mirror.get(sessionId)?.status === "idle"));
		assert.equal(readFileSync(join(secondary, "runs.txt"), "utf8").trim(), "approved");
		await b.client.request("sessions.rename", { sessionId: first.sessionId, name: "Survived" });
		await until(
			"updates from surviving Worker",
			() => !!a.sessions()?.some((s) => s.sessionId === first.sessionId && s.name === "Survived"),
		);
		console.log(
			"PASS  Each crashed slot restarted alone, restored approvals, cross-project authorization and Chord reconnect",
		);
		return { first: first.sessionPath, second: second.sessionPath, credential };
	} finally {
		await close();
	}
}

try {
	mkdirSync(primary);
	mkdirSync(secondary);
	const { first, second, credential } = await exercise(await originalSession());
	// Discover the existing databases from pool metadata without an explicit process count.
	const { connect, close, until } = pool();
	try {
		const owner = await connect("Returned");
		const mirror = new SessionMirror(owner.client);
		const [a, b] = await Promise.all([mirror.open(first), mirror.open(second)]);
		assert.equal(a.cwd, primary);
		assert.equal(b.cwd, secondary);
		assert.deepEqual(
			a.items.filter((item) => item.kind === "user").map((item) => item.text),
			["Project 0"],
		);
		assert.deepEqual(
			b.items.filter((item) => item.kind === "user").map((item) => item.text),
			["Project 1", "!echo approved >> runs.txt"],
		);
		assert(owner.sessions()?.some((s) => s.sessionId === b.sessionId && s.pinnedAt));
		const reader = await connect("Reader", credential);
		await until("member subscription after restart", () => reader.shared()?.detail?.sessionId === b.sessionId);
		const added = await mirror.create({ cwd: secondary });
		assert.match(added.sessionId, /^w1-c/);
		assert.notEqual(added.sessionId, b.sessionId);
	} finally {
		await close();
	}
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
} finally {
	rmSync(root, { recursive: true, force: true });
}
