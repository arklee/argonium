/**
 * Build the gateway on its own, for a server or any machine that needs no window: one bundled file, the terminal's
 * native module, the web client (so a browser can use it), and an `argonium` command. Needs Node 22.19 or newer on
 * the machine that runs it. The result is for this platform and architecture.
 *
 *   dist/argonium-gateway-<version>-<platform>-<arch>/   and the same as a .tar.gz
 */

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", cwd: root, ...options });
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

run("npm", ["run", "build", "-w", "@argonium/web"]);

const name = `argonium-gateway-${version}-${process.platform}-${process.arch}`;
const out = join(root, "dist", name);
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "gateway"), { recursive: true });
mkdirSync(join(out, "bin"), { recursive: true });

run(join(root, "node_modules/.bin/esbuild"), [
	join(root, "packages/gateway/src/cli.ts"),
	"--bundle",
	"--platform=node",
	"--format=esm",
	"--target=node22",
	`--outfile=${join(out, "gateway/gateway.mjs")}`,
	// A native module: shipped next to the bundle.
	"--external:@lydell/node-pty",
	"--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
	"--log-level=warning",
]);
const pty = join(root, "node_modules/@lydell");
for (const module of ["node-pty", `node-pty-${process.platform}-${process.arch}`]) {
	if (!existsSync(join(pty, module)))
		throw new Error(`Missing ${module}: the terminal's native module for this platform is not installed.`);
	cpSync(join(pty, module), join(out, "gateway/node_modules/@lydell", module), { recursive: true });
}
// The gateway finds the web client in ../web/dist from its own file.
cpSync(join(root, "packages/web/dist"), join(out, "web/dist"), { recursive: true });

writeFileSync(
	join(out, "bin/argonium"),
	'#!/bin/sh\n# argonium [serve | pair [name] | devices | revoke <id>]\nexec node "$(dirname "$(readlink -f "$0" 2>/dev/null || echo "$0")")/../gateway/gateway.mjs" "' +
		"$" +
		'{@:-serve}"\n',
);
chmodSync(join(out, "bin/argonium"), 0o755);
writeFileSync(
	join(out, "bin/argonium.cmd"),
	'@echo off\r\nif "%~1"=="" (node "%~dp0..\\gateway\\gateway.mjs" serve) else (node "%~dp0..\\gateway\\gateway.mjs" %*)\r\n',
);
writeFileSync(
	join(out, "README.txt"),
	[
		`Argonium gateway ${version} (${process.platform}-${process.arch})`,
		"",
		"Needs Node 22.19 or newer.",
		"",
		"  bin/argonium            start the gateway (this machine only: 127.0.0.1:7979)",
		"  bin/argonium pair       print a one-time code to connect a desktop app, phone or browser",
		"  bin/argonium devices    list paired devices; `revoke <id>` removes one",
		"",
		"To let other machines reach it, start it with ARGONIUM_HOST=0.0.0.0 (and ARGONIUM_PORT to change the port).",
		"Its data lives in ~/.argonium (ARGONIUM_HOME).",
		"",
	].join("\n"),
);

if (process.platform !== "win32") {
	run("tar", ["-czf", `${name}.tar.gz`, name], { cwd: join(root, "dist") });
	console.log(`\nBuilt dist/${name}.tar.gz`);
}
console.log(`Built dist/${name}`);
