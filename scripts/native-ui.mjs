import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Keep the gateway's public web directory free of native IPC and bootstrap code.
export function installNativeUI(web, dest, platform) {
	const html = readFileSync(join(web, "index.html"), "utf8");
	const entry = html.match(/<script type="module"[^>]* src="(\/assets\/[^"]+\.js)"><\/script>/);
	if (!entry) throw new Error("Missing web entry module");
	writeFileSync(
		join(dest, "index.html"),
		html.replace(
			entry[0],
			`<link rel="stylesheet" href="/native.css"><script type="module" src="/host.js" data-entry="${entry[1]}"></script>`,
		),
	);
	cpSync(join(import.meta.dirname, "native-host.js"), join(dest, "host.js"));
	cpSync(join(platform, "native.css"), join(dest, "native.css"));
}
