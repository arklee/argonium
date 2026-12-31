/** Real Gateway and WebSocket clients, isolated storage and a scripted model. ARGONIUM_EXECUTION=chord skips SIGKILL. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type ClientSync,
	type MethodParams,
	SessionMirror,
	type SessionSummary,
	type SharedView,
	WebSocketAgentClient,
} from "@argonium/shared";
import WebSocket from "ws";

const root = realpathSync(mkdtempSync(join(tmpdir(), "argonium-worker-")));
const cwd = join(root, "project");
mkdirSync(cwd);
const token = randomUUID();
const execution = process.env.ARGONIUM_EXECUTION === "chord" ? "chord" : "worker";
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
			ARGONIUM_EXECUTION: execution,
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
let leaked = false;
function connect(name: string, credential: string = token, legacy = false) {
	const frames = { chord: 0, session: 0 };
	class Socket extends WebSocket {
		constructor(url: string) {
			super(url);
			this.on("message", (data) => {
				const { kind } = JSON.parse(data.toString());
				if (kind === "chord") frames.chord++;
				if (kind === "session_event") frames.session++;
			});
		}
	}
	const client = new WebSocketAgentClient({
		token: credential,
		url: `ws://127.0.0.1:${port}`,
		clientName: name,
		requestTimeoutMs: 8000,
		loadSync: legacy ? undefined : () => import("@argonium/shared/chord"),
		WebSocketImpl: Socket as unknown as typeof globalThis.WebSocket,
	});
	if (credential !== token) {
		client.onSessionEvent(() => {
			leaked = true;
		});
		client.onGlobalEvent((event) => {
			if (event.type === "system_notification") leaked = true;
		});
	}
	clients.push(client);
	return Object.assign(client, { frames });
}
const instance = (client: WebSocketAgentClient) =>
	client.connection.status === "connected" ? client.connection.instanceId : undefined;

// Subscriptions are connection-scoped. Drop cached data immediately, even when only project access changed.
function observe<T>(
	client: WebSocketAgentClient,
	subscribe: (sync: ClientSync, listener: (value: T) => void) => () => void,
) {
	let latest: T | undefined;
	let stop: (() => void) | undefined;
	const refresh = () => {
		stop?.();
		stop = undefined;
		latest = undefined;
		if (client.connection.status !== "connected") return;
		if (!client.hasCapability("sync.chord.v1") || !client.sync) {
			failure = new Error("Missing Chord sync on connected client");
			return;
		}
		stop = subscribe(client.sync, (value) => {
			latest = value;
		});
	};
	client.onConnectionChange(refresh);
	refresh();
	return () => latest;
}

function observeShared(client: WebSocketAgentClient, readOnly = false) {
	return observe<SharedView>(client, (sync, listener) =>
		sync.onShared((view) => {
			const json = JSON.stringify(view);
			if (
				(readOnly && view.detail?.answers.length) ||
				json.includes(JSON.stringify(cwd).slice(1, -1)) ||
				/"(tools|toolCallId|pendingInteractions|sessionPath)":/.test(json)
			)
				leaked = true;
			listener(view);
		}),
	);
}

try {
	await until("initial startup", () => !!port && (execution === "chord" || workers.length === 1));
	const a = connect("A");
	const b = connect("B");
	const legacy = connect("Legacy", token, true);
	const summaries = observe<SessionSummary[]>(b, (sync, listener) => sync.onSessions(listener));
	const first = new SessionMirror(a);
	const second = new SessionMirror(b, { paged: true });
	const third = new SessionMirror(legacy);
	const { sessionId, sessionPath } = await first.create({ cwd });
	assert(sessionPath);
	await Promise.all([second.open(sessionPath), third.open(sessionPath)]);
	assert(a.sync && b.sync && !legacy.sync);
	const pair = async (name: string, params: MethodParams<"devices.createPairing">) => {
		const { code } = await a.request("devices.createPairing", params);
		const paired = await fetch(`http://127.0.0.1:${port}/pair`, { method: "POST", body: JSON.stringify({ code }) });
		assert(paired.ok);
		const guest = (await paired.json()) as { token: string };
		assert(guest.token && guest.token !== token);
		return connect(name, guest.token);
	};
	const member = await pair("Reader", { newUser: { name: "Reader", projects: [cwd] } });
	const reader = observeShared(member, true);
	const empty = () => reader()?.sessions.length === 0 && reader()?.detail === null;
	const forbidden = { code: "forbidden" };
	await assert.rejects(member.request("sessions.open", { sessionPath }), forbidden);
	await until("initial private session hidden", empty);
	const before = instance(a);
	assert(before && clients.every((client) => instance(client) === before));

	// Appending leaves durable evidence of each execution, including an accidental replay.
	const marker = join(cwd, "runs.txt");
	const prompt = { sessionId, clientMessageId: randomUUID(), text: "!echo approved >> runs.txt" };
	await a.request("sessions.prompt", prompt);
	const mirrors = [first, second, third];
	const waiting = () => mirrors.every((mirror) => mirror.get(sessionId)?.pendingInteractions.length === 1);
	const summary = () => summaries()?.find((entry) => entry.sessionId === sessionId);
	await until("approval on all clients and in the session list", () => waiting() && !!summary()?.awaitingInput);
	const interaction = first.get(sessionId)!.pendingInteractions[0]!;
	assert.equal(interaction.kind, "tool_approval");
	assert.equal(second.get(sessionId)!.pendingInteractions[0]!.id, interaction.id);
	assert(!existsSync(marker));
	if (execution === "worker") {
		const stale = mirrors.map((mirror) => mirror.get(sessionId));
		const sync = a.sync;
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
			() =>
				waiting() &&
				!!summary()?.awaitingInput &&
				empty() &&
				mirrors.every((mirror, i) => !mirror.isSyncing(sessionId) && mirror.get(sessionId) !== stale[i]),
		);
		assert(a.sync && a.sync !== sync);
		for (const mirror of mirrors) assert.equal(mirror.get(sessionId)!.pendingInteractions[0]!.id, interaction.id);
		console.log("PASS  Worker crash, new instance, automatic restoration of subscriptions and approval");
	}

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
	await until("settlement on all clients", () =>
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
	await until(
		"settled session summary",
		() => summary()?.messageCount === 1 && !summary()?.running && !summary()?.awaitingInput,
	);
	for (const client of [a, b]) assert(client.frames.chord > 0 && client.frames.session === 0);
	assert(legacy.frames.session > 0 && legacy.frames.chord === 0);
	console.log("PASS  Chord full and paged mirrors with no duplicate events, legacy mirror receiving session_event");
	console.log("PASS  Prompt deduplication and one execution for two racing approvals");

	// The restored worker must also know the paired member's project access, including revocation.
	const read = () => member.request("collaboration.read", { sessionId });
	await assert.rejects(read(), forbidden);
	await a.request("sessions.sharePreview", { sessionId });
	await a.request("sessions.setShared", { sessionId, shared: true });
	const shared = await read();
	assert.equal(shared.messages[0]?.text, prompt.text);
	assert(!shared.canAsk);
	await until(
		"newly shared session selected automatically",
		() => reader()?.detail?.sessionId === sessionId && !!summary()?.shared,
	);
	assert.deepEqual(reader()?.detail, shared);
	await assert.rejects(member.request("collaboration.ask", { sessionId, question: "Blocked" }), forbidden);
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
	await until("subscriptions cleared on revocation", empty);
	await assert.rejects(read(), forbidden);
	assert.deepEqual((await member.request("collaboration.list", {})).sessions, []);
	await setProjects([cwd]);
	await until("subscriptions restored on regrant", () => reader()?.detail?.sessionId === sessionId);
	assert.deepEqual((await read()).messages, shared.messages);
	assert.deepEqual(reader()?.detail, shared);

	// Two independently paired devices of one account should share only that account's private thread.
	const asker = await pair("Asker", { newUser: { name: "Asker", projects: [cwd], askProjects: [cwd] } });
	const user = (await asker.request("users.list", {})).users.find((entry) => entry.current);
	assert(user && user.id !== me.id);
	const twin = await pair("Second device", { userId: user.id });
	const views = [observeShared(asker), observeShared(twin)];
	await until("question permission on both devices", () => views.every((view) => view()?.detail?.canAsk));
	const question = `Private question ${randomUUID()}`;
	const { answers } = await asker.request("collaboration.ask", { sessionId, question });
	assert.equal(answers.length, 2);
	assert.equal(answers[0]?.text, question);
	await until("private answers on both devices", () => views.every((view) => view()?.detail?.answers.length === 2));
	for (const view of views) assert.deepEqual(view()?.detail?.answers, answers);
	assert.deepEqual(reader()?.detail, shared);
	assert.deepEqual(await read(), shared);
	await twin.request("collaboration.clear", { sessionId });
	await until("thread cleared from second device", () => views.every((view) => view()?.detail?.answers.length === 0));
	console.log("PASS  Same-account private answers and clearing, isolated from the read-only member");

	const extra = (await first.create({ cwd })).sessionId;
	await a.request("sessions.prompt", { sessionId: extra, clientMessageId: randomUUID(), text: "Second topic" });
	await until("second topic settled", () => first.get(extra)?.status === "idle" && !!first.get(extra)?.items.length);
	await a.request("sessions.sharePreview", { sessionId: extra });
	await a.request("sessions.setShared", { sessionId: extra, shared: true });
	await until("second session shared", () => reader()?.sessions.length === 2);
	await member.sync!.selectShared(extra);
	await until("second session selected", () => reader()?.detail?.sessionId === extra);
	assert.equal(reader()?.detail?.messages[0]?.text, "Second topic");
	await a.request("sessions.rename", { sessionId: extra, name: "Updated topic" });
	await until(
		"renamed in both shared views",
		() =>
			reader()?.detail?.title === "Updated topic" &&
			!!reader()?.sessions.some((s) => s.sessionId === extra && s.title === "Updated topic"),
	);
	await member.sync!.selectShared(sessionId);
	await until("original session reselected", () => reader()?.detail?.sessionId === sessionId);
	await a.request("sessions.setShared", { sessionId: extra, shared: false });
	await a.request("sessions.setShared", { sessionId, shared: false });
	await until(
		"unshared sessions removed from all views",
		() =>
			empty() && views.every((view) => view()?.sessions.length === 0 && view()?.detail === null) && !summary()?.shared,
	);
	await assert.rejects(read(), forbidden);
	for (const client of [member, asker, twin]) assert(client.frames.chord > 0 && client.frames.session === 0);
	assert(!leaked, "member received developer data or another user's answers");
	console.log("PASS  Member isolation, project revocation, regrant, live selection and unsharing");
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
