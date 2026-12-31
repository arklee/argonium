/** Real Gateway, Worker and WebSocket clients, isolated storage and a scripted model. Run with Bun. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SessionMirror, WebSocketAgentClient } from "@argonium/shared";
import WebSocket from "ws";

const root = realpathSync(mkdtempSync(join(tmpdir(), "argonium-worker-")));
const cwd = join(root, "project");
mkdirSync(cwd);
const token = randomUUID();
const executable = process.env.ARGONIUM_VERIFY_EXECUTABLE;
const entry = process.env.ARGONIUM_VERIFY_BUNDLE ?? join(import.meta.dirname, "../src/main.ts");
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
			ARGONIUM_CWD: cwd,
			ARGONIUM_HOST: "127.0.0.1",
			ARGONIUM_PORT: "0",
			ARGONIUM_TOKEN: token,
			ARGONIUM_EXECUTION: "worker",
			ARGONIUM_EXTERNAL_AGENTS: "off",
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_FAUX: "1",
			ARGONIUM_FAUX_TPS: "800",
		},
		stdio: ["ignore", "ignore", "pipe", "ipc"],
	},
);
let port = 0;
const workers: number[] = [];
let failure: Error | undefined;
gateway.once("error", (error) => {
	failure = error;
});
gateway.stderr!.on("data", (data) => {
	if (process.env.VERBOSE) process.stderr.write(data);
});
gateway.on("message", (event: { type?: string; pid?: number; port?: number }) => {
	if (event.type === "worker-ready" && event.pid) workers.push(event.pid);
	if (event.type === "gateway-ready" && event.port) port = event.port;
});

async function until(label: string, done: () => boolean) {
	const deadline = Date.now() + 30_000;
	while (!done()) {
		if (failure) throw failure;
		if (gateway.exitCode !== null || gateway.signalCode !== null) throw new Error(`Gateway exited during ${label}`);
		if (Date.now() > deadline) throw new Error(`Timed out during ${label}. Run with VERBOSE=1 for details.`);
		await sleep(30);
	}
}
const clients: WebSocketAgentClient[] = [];
function connect(name: string, credential: string = token) {
	const client = new WebSocketAgentClient({
		token: credential,
		url: `ws://127.0.0.1:${port}`,
		clientName: name,
		requestTimeoutMs: 8000,
		WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
	});
	clients.push(client);
	return client;
}
const instance = (client: WebSocketAgentClient) =>
	client.connection.status === "connected" ? client.connection.instanceId : undefined;

try {
	await until("initial startup", () => !!port && workers.length === 1);
	const a = connect("A");
	const b = connect("B");
	const first = new SessionMirror(a);
	const second = new SessionMirror(b, { paged: true });
	const { sessionId, sessionPath } = await first.create({ cwd });
	assert(sessionPath);
	await second.open(sessionPath);
	const { code } = await a.request("devices.createPairing", { newUser: { name: "Reader", projects: [cwd] } });
	const paired = await fetch(`http://127.0.0.1:${port}/pair`, { method: "POST", body: JSON.stringify({ code }) });
	assert(paired.ok);
	const guest = (await paired.json()) as { token: string };
	assert(guest.token && guest.token !== token);
	const member = connect("Reader", guest.token);
	let leaked = false;
	member.onSessionEvent(() => {
		leaked = true;
	});
	member.onGlobalEvent((event) => {
		if (event.type === "system_notification") leaked = true;
	});
	const forbidden = { code: "forbidden" };
	await assert.rejects(member.request("sessions.open", { sessionPath }), forbidden);
	const before = instance(a);
	assert(before && clients.every((client) => instance(client) === before));

	// Appending leaves durable evidence of each execution, including an accidental replay.
	const marker = join(cwd, "runs.txt");
	const prompt = { sessionId, clientMessageId: randomUUID(), text: "!echo approved >> runs.txt" };
	await a.request("sessions.prompt", prompt);
	const mirrors = [first, second];
	const waiting = () => mirrors.every((mirror) => mirror.get(sessionId)?.pendingInteractions.length === 1);
	await until("both clients seeing the approval", waiting);
	const interaction = first.get(sessionId)!.pendingInteractions[0]!;
	assert.equal(interaction.kind, "tool_approval");
	assert.equal(second.get(sessionId)!.pendingInteractions[0]!.id, interaction.id);
	assert(!existsSync(marker));
	const stale = mirrors.map((mirror) => mirror.get(sessionId));
	assert.equal(workers.length, 1);
	const pid = workers[0]!;
	assert(Number.isSafeInteger(pid) && pid > 1 && pid !== gateway.pid && pid !== process.pid);
	process.kill(pid, "SIGKILL");
	await until("replacement worker and reconnect", () => {
		const current = instance(a);
		return (
			workers.length > 1 && !!current && current !== before && clients.every((client) => instance(client) === current)
		);
	});
	assert.equal(workers.length, 2);
	assert.notEqual(workers[1], pid);
	// Use the same mirrors as the frontend. Never force a reopen or count a stale card as restored.
	await until(
		"automatic reattachment",
		() => waiting() && mirrors.every((mirror, i) => !mirror.isSyncing(sessionId) && mirror.get(sessionId) !== stale[i]),
	);
	for (const mirror of mirrors) assert.equal(mirror.get(sessionId)!.pendingInteractions[0]!.id, interaction.id);
	console.log("PASS  Worker crash, new instance, both clients automatically restored the pending approval");

	const answer = { sessionId, interactionId: interaction.id, response: { decision: "allow" } } as const;
	await assert.rejects(member.request("sessions.attach", { sessionId, sinceSeq: 0 }), forbidden);
	await assert.rejects(member.request("interactions.respond", answer), forbidden);
	await b.request("sessions.prompt", prompt);
	assert(!existsSync(marker));
	const replies = await Promise.all([
		a.request("interactions.respond", answer),
		b.request("interactions.respond", answer),
	]);
	assert.equal(replies.filter((reply) => reply.accepted).length, 1);
	await until("settlement on both clients", () =>
		mirrors.every((mirror) => {
			const state = mirror.get(sessionId);
			return state?.status === "idle" && !state.pendingInteractions.length && !state.queue.followUp.length;
		}),
	);
	for (const mirror of mirrors) {
		const state = mirror.get(sessionId)!;
		assert.equal(state.items.filter((item) => item.kind === "user").length, 1);
		assert.deepEqual(
			Object.values(state.tools).map((tool) => tool.status),
			["done"],
		);
	}
	assert.equal(readFileSync(marker, "utf8").trim(), "approved");
	console.log("PASS  Prompt deduplication and one execution for two racing approvals");

	// The restored worker must also know the paired member's project access, including revocation.
	const read = () => member.request("collaboration.read", { sessionId });
	await assert.rejects(read(), forbidden);
	await a.request("sessions.sharePreview", { sessionId });
	await a.request("sessions.setShared", { sessionId, shared: true });
	const shared = await read();
	assert.equal(shared.messages[0]?.text, prompt.text);
	assert(!shared.canAsk);
	const me = (await member.request("users.list", {})).users.find((user) => user.current);
	assert(me && me.role === "member");
	const setProjects = async (projects: string[]) => {
		const previous = member.connection;
		await a.request("users.update", { userId: me.id, projects });
		await until(
			"project access reconnect",
			() => member.connection !== previous && member.connection.status === "connected",
		);
	};
	await setProjects([]);
	await assert.rejects(read(), forbidden);
	assert.deepEqual((await member.request("collaboration.list", {})).sessions, []);
	await setProjects([cwd]);
	assert.deepEqual((await read()).messages, shared.messages);
	await a.request("sessions.setShared", { sessionId, shared: false });
	await assert.rejects(read(), forbidden);
	assert(!leaked, "member received private session events");
	console.log("PASS  Member isolation, project revocation, regrant and unsharing after restart");
	// An idle HTTP client must not be able to keep the execution owner alive on app exit.
	const socket = createConnection(port, "127.0.0.1");
	socket.on("error", () => {});
	try {
		await once(socket, "connect");
		socket.write("POST /pair HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 128\r\n\r\n{");
		await sleep(40);
		const exited = once(gateway, "exit", { signal: AbortSignal.timeout(6000) });
		gateway.kill("SIGTERM");
		const [status] = await exited;
		assert.equal(status, 0);
		console.log("PASS  Clean shutdown despite an incomplete HTTP request");
	} finally {
		socket.destroy();
	}
} finally {
	for (const client of clients) client.close();
	if (gateway.pid && gateway.exitCode === null && gateway.signalCode === null) {
		const exited = new Promise<void>((resolve) => gateway.once("exit", () => resolve()));
		const timer = setTimeout(() => gateway.kill("SIGKILL"), 8000);
		gateway.kill("SIGTERM");
		await exited;
		clearTimeout(timer);
	}
	rmSync(root, { recursive: true, force: true });
}
