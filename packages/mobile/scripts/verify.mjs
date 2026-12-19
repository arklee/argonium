/** Exercise the phone's actual network adapter against an isolated, scripted Gateway. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../../gateway/src/config.ts";
import { startGateway } from "../../gateway/src/gateway.ts";
import { pair } from "../src/remote.ts";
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

	const { code } = gateway.devices.createPairing();
	phone = await pair(`http://127.0.0.1:${port}`, code, AbortSignal.timeout(5000));
	await waitFor("list", () => phone.list().some((s) => s.id === id));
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
	console.log("Mobile pairing, session list, history, streaming and stop passed.");
} finally {
	phone?.dispose();
	await gateway?.close();
	rmSync(home, { recursive: true, force: true });
}
