/** Exercise the phone's actual network adapter against an isolated, scripted Gateway. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../../gateway/src/config.ts";
import { startGateway } from "../../gateway/src/gateway.ts";
import { connect, pair } from "../src/remote.ts";
import { messages, progress } from "../src/thread.ts";

async function waitFor(label, test) {
	for (let n = 0; n < 500; n++) {
		if (test()) return;
		await sleep(40);
	}
	throw new Error(`Timed out waiting for ${label}`);
}

const home = mkdtempSync(join(tmpdir(), "argonium-mobile-"));
let gateway;
let phone;
try {
	gateway = await startGateway(
		loadConfig({
			PATH: process.env.PATH,
			ARGONIUM_HOST: "127.0.0.1",
			ARGONIUM_HOME: home,
			ARGONIUM_CWD: home,
			ARGONIUM_PORT: "0",
			ARGONIUM_FAUX: "1",
			ARGONIUM_FAUX_TPS: "180",
			ARGONIUM_EXTERNAL_AGENTS: "off",
		}),
	);
	assert.match(gateway.model, /faux/);
	const { port } = gateway.server.http.address();
	const { id } = await gateway.registry.create(home, "owner");
	await gateway.registry.prompt(id, "seed", "hello", false);

	const { code } = gateway.devices.createPairing(undefined, { newUser: { name: "Mobile test", admin: true } });
	const credentials = await pair(`http://127.0.0.1:${port}`, code, AbortSignal.timeout(5000));
	const device = gateway.devices.verify(credentials.token);
	phone = connect(credentials);
	await waitFor("list", () => phone.list().some((s) => s.id === id));
	assert.ok(phone.projects.some((p) => p.cwd === home));
	await assert.rejects(phone.create({ cwd: join(home, "missing") }));
	await phone.open(id);
	const current = () => phone.get(id);
	await waitFor("initial answer", () => phone.ready(id) && current()?.lastRunOutcome === "completed");
	let streaming = false;
	phone.onChange = () => {
		if (current() && progress(current()) === "正在回复") streaming = true;
	};
	await phone.send(id, "手机发送", "mobile-turn");
	await waitFor("streamed answer", () => current()?.status === "idle" && messages(current()).length >= 4);
	assert.match(messages(current()).at(-1).text, /手机发送/);
	assert.ok(streaming);

	await phone.send(id, "stop me", "mobile-stop");
	await waitFor("run start", () => current()?.status === "running");
	await phone.stop(id);
	await waitFor("run stop", () => current()?.status === "idle");

	const creating = phone.create({ cwd: home });
	await assert.rejects(phone.create({ cwd: home }));
	const projectId = await creating;
	assert.equal(phone.get(projectId).cwd, home);
	assert.equal(phone.get(id), undefined);
	await waitFor("empty new session", () => phone.list().some((s) => s.id === projectId));
	await phone.send(projectId, "新会话", "mobile-project");
	await waitFor("project answer", () => phone.get(projectId)?.lastRunOutcome === "completed");
	assert.ok(phone.folderless);
	const chatId = await phone.create({ folderless: true });
	assert.equal(phone.get(chatId).folderless, true);
	assert.notEqual(phone.get(chatId).cwd, home);
	await waitFor("folderless summary", () => phone.list().some((s) => s.id === chatId && s.project === "无文件夹"));
	phone.drafts.set(chatId, "还没发送");
	await phone.open(projectId);
	await phone.refresh();
	assert.ok(phone.list().some((s) => s.id === chatId));
	await phone.open(chatId);
	assert.equal(phone.drafts.get(chatId), "还没发送");
	phone.drafts.delete(chatId);
	await phone.open(projectId);
	await phone.refresh();
	assert.ok(!phone.list().some((s) => s.id === chatId));
	phone.dispose();

	// Simulate a cold launch using just the device credential. The short code is already consumed.
	phone = connect(JSON.parse(JSON.stringify(credentials)));
	await waitFor("restored session", () => phone.list().some((s) => s.id === projectId));
	await phone.open(projectId);
	assert.match(messages(phone.get(projectId)).at(-1).text, /新会话/);

	// A change in permissions drops the live socket. Reconnect with the same token, not a new code.
	phone.drafts.set(projectId, "未发送的草稿");
	gateway.devices.users.update(device.userId, { admin: false });
	await waitFor("restricted reconnect", () => phone.member);
	assert.equal(phone.canCreate, false);
	assert.equal(phone.get(projectId), undefined);
	assert.equal(phone.drafts.size, 0);
	assert.deepEqual(phone.list(), []);
	assert.equal(phone.projects, undefined);
	await assert.rejects(phone.open(projectId));
	await assert.rejects(phone.create({ cwd: home }));
	gateway.devices.users.update(device.userId, { admin: true });
	await waitFor("restored permissions", () => phone.list().some((s) => s.id === projectId));
	await phone.open(projectId);
	assert.ok(phone.ready(projectId));

	gateway.devices.revoke(device.id);
	await waitFor("revocation", () => phone.revoked);
	assert.equal(phone.ready(projectId), false);
	assert.equal(phone.get(projectId), undefined);
	assert.deepEqual(phone.list(), []);
	assert.equal(phone.projects, undefined);
	await assert.rejects(phone.create({ folderless: true }));
	console.log("Mobile pairing, chat, creation, drafts, restore, permission changes and revocation passed.");
} finally {
	phone?.dispose();
	await gateway?.close();
	rmSync(home, { recursive: true, force: true });
}
