/** End-to-end role checks on an ephemeral gateway using the scripted model. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Methods, WebSocketAgentClient } from "@argonium/shared";
import WebSocket from "ws";
import { loadConfig } from "../src/config.ts";
import { startGateway } from "../src/gateway.ts";

const home = mkdtempSync(join(tmpdir(), "argonium-collab-"));
const root = mkdtempSync(join(tmpdir(), "argonium-project-"));
const config = loadConfig({
	ARGONIUM_HOME: home,
	ARGONIUM_PORT: "0",
	ARGONIUM_CWD: root,
	ARGONIUM_EXTERNAL_AGENTS: "off",
	ARGONIUM_FAUX: "1",
	ARGONIUM_FAUX_TPS: "800",
	ARGONIUM_SANDBOX: "off",
	PATH: process.env.PATH,
});
const gateway = await startGateway(config);
const clients: WebSocketAgentClient[] = [];
try {
	const address = gateway.server.http.address();
	assert(address && typeof address !== "string");
	const url = `127.0.0.1:${address.port}`;
	const connect = (token: string) => {
		const client = new WebSocketAgentClient({
			token,
			url: `ws://${url}`,
			clientName: "verify",
			WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
		});
		clients.push(client);
		return client;
	};
	const owner = connect(config.token);
	const invite = async (newUser: Methods["devices.createPairing"]["params"]["newUser"]) => {
		const { code } = await owner.request("devices.createPairing", { newUser });
		const { token } = (await fetch(`http://${url}/pair`, { method: "POST", body: JSON.stringify({ code }) }).then((r) =>
			r.json(),
		)) as { token: string };
		const client = connect(token);
		const me = (await client.request("users.list", {})).users.find((u) => u.current)!;
		return { client, me, token };
	};
	const wait = async (ok: () => boolean | Promise<boolean>) => {
		for (let n = 0; n < 150; n++) {
			if (await ok()) return;
			await sleep(80);
		}
		throw new Error("Timed out");
	};
	const { client: admin, me: manager } = await invite({ name: "Dev", admin: true });
	const { client: member, me } = await invite({ name: "Reader", projects: [root], askProjects: [root] });
	const { client: viewer } = await invite({ name: "Viewer", projects: [root] });
	const { client: other } = await invite({ name: "Other", projects: [home] });
	assert.equal(manager.role, "admin");
	assert.equal(me.role, "member");
	assert.deepEqual(
		(await member.request("devices.list", {})).devices.map((d) => d.userId),
		[me.id],
	);
	assert.equal((await member.request("users.list", {})).users.length, 1);
	const forbidden = (request: Promise<unknown>) => assert.rejects(request, { code: "forbidden" });
	await forbidden(admin.request("users.update", { userId: me.id, admin: true }));
	await forbidden(admin.request("devices.createPairing", { userId: "owner" }));
	await forbidden(admin.request("settings.update", { defaultPermissionMode: "full-access" }));
	for (const capability of ["settings.prompt", "network.proxy"] as const) {
		assert(owner.hasCapability(capability));
		assert(!admin.hasCapability(capability));
		assert(!member.hasCapability(capability));
	}
	const prompt = await owner.request("settings.prompt.get", {});
	const edit = {
		revision: prompt.revision,
		overrides: { preamble: "  A test role ", rules: ["- First", "", "* Second"] },
	};
	for (const other of [admin, member]) {
		await forbidden(other.request("settings.prompt.get", {}));
		await forbidden(other.request("settings.prompt.save", edit));
	}
	const changed = await owner.request("settings.prompt.save", edit);
	assert.deepEqual(changed.overrides, { preamble: "A test role", rules: ["First", "Second"] });
	assert.deepEqual(changed, await owner.request("settings.prompt.get", {}));
	await assert.rejects(owner.request("settings.prompt.save", edit), { code: "conflict" });
	await assert.rejects(
		owner.request("settings.prompt.save", { revision: changed.revision, overrides: { preamble: "a".repeat(8193) } }),
		{ code: "bad_request" },
	);
	assert(!JSON.stringify(await admin.request("settings.get", {})).includes("A test role"));
	await owner.request("settings.prompt.save", { revision: changed.revision, overrides: {} });
	const proxy = { mode: "manual", url: "http://127.0.0.1:7890" } as const;
	await owner.request("settings.update", { argon: { proxy } });
	for (const invalid of [
		{ pi: { enabledModels: ["old"] } },
		{ argon: { planMode: false, proxy: { mode: "direct" } } },
		{ argon: { subagents: { enableExtensions: true } } },
		{ prompt: { rules: [] } },
	]) {
		await assert.rejects(owner.request("settings.update", invalid as Methods["settings.update"]["params"]), {
			code: "bad_request",
		});
	}
	assert.deepEqual((await owner.request("settings.get", {})).proxyStatus, {
		source: "manual",
		effectiveUrl: proxy.url,
	});
	assert(!JSON.stringify(await admin.request("settings.get", {})).includes(proxy.url));
	await assert.rejects(
		owner.request("settings.update", { argon: { proxy: { mode: "manual", url: "https://name:pass@proxy" } } }),
		{ code: "bad_request" },
	);
	await owner.request("settings.update", { argon: { proxy: { mode: "auto" } } });
	// Tightening the default must also settle calls already waiting in sessions that inherit it.
	const pendingId = (await admin.request("sessions.create", { cwd: root })).state.sessionId;
	const pending = await gateway.registry.open(pendingId);
	await admin.request("sessions.prompt", { sessionId: pendingId, text: "!echo pending", clientMessageId: "approval" });
	await wait(() => pending.state.pendingInteractions.length === 1);
	const interactionId = pending.state.pendingInteractions[0]!.id;
	await owner.request("settings.update", { defaultPermissionMode: "read-only" });
	assert.equal(pending.state.permissionMode, "read-only");
	const stale = await admin.request("interactions.respond", {
		sessionId: pendingId,
		interactionId,
		response: { decision: "allow_project" },
	});
	assert.equal(stale.accepted, false);
	await wait(() => !pending.state.pendingInteractions.length && !pending.running);
	assert.deepEqual((await admin.request("sessions.permissionRules", { sessionId: pendingId })).project, []);
	await owner.request("settings.update", { defaultPermissionMode: "workspace-write" });
	await admin.request("sessions.prompt", {
		sessionId: pendingId,
		text: "!echo planning",
		clientMessageId: "plan-approval",
	});
	await wait(() => pending.state.pendingInteractions.length === 1);
	await admin.request("sessions.setPlanMode", { sessionId: pendingId, active: true });
	await wait(() => !pending.state.pendingInteractions.length && !pending.running);
	assert.deepEqual((await admin.request("sessions.permissionRules", { sessionId: pendingId })).project, []);
	console.log("PASS  inherited read-only and planning cancel pending approvals and prevent stale project grants");
	const events: string[] = [];
	const privateEvents: string[] = [];
	other.onGlobalEvent((e) => privateEvents.push(e.type));
	member.onGlobalEvent((e) => events.push(e.type));
	member.onSessionEvent(() => events.push("raw"));
	const { state } = await admin.request("sessions.create", { cwd: root });
	const { sessionId } = state;
	await admin.request("sessions.prompt", { sessionId, text: "Project overview", clientMessageId: "q1" });
	await wait(async () =>
		(await gateway.registry.open(sessionId)).state.items.some((i) => i.kind === "assistant" && !i.streaming),
	);
	assert.deepEqual((await member.request("collaboration.list", {})).sessions, []);
	await forbidden(member.request("collaboration.read", { sessionId }));
	await admin.request("sessions.sharePreview", { sessionId });
	await admin.request("sessions.setShared", { sessionId, shared: true });
	const transcript = await member.request("collaboration.read", { sessionId });
	assert.equal(transcript.canAsk, true);
	assert.equal(transcript.messages[0]?.text, "Project overview");
	assert(!JSON.stringify(transcript).includes(root));
	assert(transcript.messages.every((m) => Object.keys(m).sort().join() === "role,text"));
	await forbidden(other.request("collaboration.read", { sessionId }));
	await forbidden(viewer.request("collaboration.ask", { sessionId, question: "What?" }));
	await forbidden(member.request("sessions.attach", { sessionId, sinceSeq: 0 }));
	await forbidden(member.request("sessions.open", { sessionPath: state.sessionPath! }));
	await forbidden(member.request("sessions.prompt", { sessionId, text: "no", clientMessageId: "blocked" }));
	await forbidden(member.request("sessions.setPermissionMode", { sessionId, mode: "full-access" }));
	await forbidden(member.request("sessions.setShared", { sessionId, shared: false }));
	const qa = await member.request("collaboration.ask", { sessionId, question: "Summarize." });
	assert.equal(qa.answers.length, 2);
	assert.equal((await viewer.request("collaboration.read", { sessionId })).answers.length, 0);
	assert.deepEqual((await member.request("collaboration.read", { sessionId })).messages, transcript.messages);
	assert(events.includes("shared_changed") && events.every((e) => e === "shared_changed"));
	assert.deepEqual(privateEvents, []);
	await member.request("collaboration.clear", { sessionId });
	assert.equal((await member.request("collaboration.read", { sessionId })).answers.length, 0);
	await member.request("collaboration.ask", { sessionId, question: "A private follow-up" });
	await forbidden(member.request("sessions.sharePreview", { sessionId }));
	const inFlight = forbidden(member.request("collaboration.ask", { sessionId, question: "This should be cancelled." }));
	await sleep(20);
	console.log("PASS  creator controls, project isolation, private questions, no developer data or events");
	await admin.request("sessions.setShared", { sessionId, shared: false });
	await inFlight;
	await forbidden(member.request("collaboration.read", { sessionId }));
	await admin.request("sessions.sharePreview", { sessionId });
	await admin.request("sessions.setShared", { sessionId, shared: true });
	assert.equal((await member.request("collaboration.read", { sessionId })).answers.length, 0);
	// An edited prompt creates a different conversation under the same session id.
	const loaded = await gateway.registry.open(sessionId);
	const original = loaded.state.items.find((i) => i.kind === "user")!;
	const preview = await admin.request("sessions.sharePreview", { sessionId });
	await member.request("collaboration.ask", { sessionId, question: "Remember this branch only" });
	const notices = events.length;
	await admin.request("sessions.editMessage", {
		sessionId,
		itemId: original.id,
		text: "Private revision",
		clientMessageId: "q2",
	});
	await forbidden(member.request("collaboration.read", { sessionId }));
	await wait(
		() =>
			events.length > notices &&
			!loaded.running &&
			loaded.state.items.some((i) => i.kind === "assistant" && !i.streaming),
	);
	assert.deepEqual((await member.request("collaboration.list", {})).sessions, []);
	await assert.rejects(admin.request("sessions.setShared", { sessionId, shared: true, branch: preview.branch }), {
		code: "conflict",
	});
	await assert.rejects(admin.request("sessions.setShared", { sessionId, shared: true }), { code: "conflict" });
	const updated = await admin.request("sessions.sharePreview", { sessionId });
	await admin.request("sessions.setShared", { sessionId, shared: true, branch: updated.branch });
	const revision = await member.request("collaboration.read", { sessionId });
	assert.equal(revision.messages[0]?.text, "Private revision");
	assert.deepEqual(revision.answers, []);
	const edited = loaded.state.items.find((i) => i.kind === "user")!;
	await admin.request("sessions.switchBranch", { sessionId, itemId: edited.id, direction: -1 });
	await forbidden(member.request("collaboration.read", { sessionId }));
	await admin.request("sessions.sharePreview", { sessionId });
	await admin.request("sessions.setShared", { sessionId, shared: true });
	console.log("PASS  editing, stale previews, branch switches and private history");
	await owner.request("users.update", { userId: manager.id, admin: false, projects: [root] });
	await wait(() => admin.hasCapability("collaboration.member"));
	await forbidden(admin.request("sessions.attach", { sessionId, sinceSeq: 0 }));
	await forbidden(admin.request("sessions.prompt", { sessionId, text: "no", clientMessageId: "demoted" }));
	await owner.request("users.update", { userId: me.id, projects: [] });
	await wait(
		() => member.connection.status === "connected" && gateway.server.connections().some((c) => c.userId === me.id),
	);
	await forbidden(member.request("collaboration.read", { sessionId }));
	assert.deepEqual((await member.request("collaboration.list", {})).sessions, []);
	await owner.request("sessions.setArchived", { sessionPath: state.sessionPath!, archived: true });
	await forbidden(viewer.request("collaboration.read", { sessionId }));
	await owner.request("sessions.setArchived", { sessionPath: state.sessionPath!, archived: false });
	await forbidden(viewer.request("collaboration.read", { sessionId }));
	console.log("PASS  cancellation, unshare, demotion, lost project, reconnect, replay and archive");
} finally {
	for (const c of clients) c.close();
	await gateway.close();
	for (const dir of [root, home]) rmSync(dir, { recursive: true, force: true });
}
