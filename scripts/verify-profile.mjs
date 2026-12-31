// Check the actual production output, including lazy chunks and the native WebView entrypoint.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildWeb, root, webDist } from "./build.mjs";
import { experimental, profile, withWorker } from "./features.ts";

function verify(component, source, markers) {
	for (const marker of markers) {
		assert.equal(
			source.includes(marker),
			experimental,
			`${component} (${profile}): unexpected presence or absence of ${marker}`,
		);
	}
}

buildWeb(true);
const assets = join(webDist, "assets");
const web = readdirSync(assets)
	.filter((name) => name.endsWith(".js"))
	.map((name) => readFileSync(join(assets, name), "utf8"))
	.join("\n");
verify("Web", web, [
	"data-skydive-launcher",
	"data-skydive-panel",
	"Skydive desktop assistant",
	"Skydive 桌面助手",
	"browser.launch",
	"browser.stop",
	"127.0.0.1:9222",
]);
const desktop = join(root, "packages/desktop-tauri");
const bridge = readFileSync(join(desktop, "dist/web/host.js"), "utf8");
verify("Desktop", bridge, ["skydive_pointer_commit", "RTCPeerConnection"]);
const gateway = readFileSync(join(desktop, "src-tauri/runtime/gateway/gateway.mjs"), "utf8");
verify("Gateway", gateway, ["browser.launch", "browser.stop", "skydive.offer", "chatgpt.com/realtime/sd"]);
for (const marker of ["argonium.execution", "argonium.delivery"]) {
	assert.equal(gateway.includes(marker), withWorker, `Gateway: unexpected presence or absence of ${marker}`);
}
console.log(`Verified ${profile} Web, desktop bridge and Gateway.`);
