import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { root } from "./build.mjs";
import { devEnv } from "./dev-env.mjs";

const target = process.argv[2] ?? "web";
if (!["web", "desktop", "mac", "windows", "electron"].includes(target)) {
	throw new Error("Choose web, desktop, mac, windows or electron");
}
function check(label, ok, detail) {
	console.log(`${ok ? "OK" : "FAIL"}  ${label}  ${detail}`);
	if (!ok) process.exitCode = 1;
}
function tool(command, ...args) {
	const result = spawnSync(command, args, { encoding: "utf8", timeout: 10000 });
	check(command, result.status === 0, (result.stdout || result.stderr || result.error?.message || "").split("\n")[0]);
}
const [major, minor] = process.versions.node.split(".").map(Number);
check("Node", major > 22 || (major === 22 && minor >= 19), process.version);
if (process.env.npm_execpath) tool(process.execPath, process.env.npm_execpath, "--version");
const require = createRequire(import.meta.url);
const deps = ["typescript", "esbuild", "@biomejs/biome/package.json", "vite", "tsx", "@lydell/node-pty"];
if (target === "desktop") deps.push("@tauri-apps/cli/tauri.js");
if (target === "electron") deps.push("electron/package.json");
for (const dep of deps) {
	try {
		require.resolve(dep);
		console.log(`OK  ${dep}`);
	} catch {
		check(dep, false, "Run npm ci");
	}
}
if (target === "desktop") {
	process.env.PATH += delimiter + join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
	tool("cargo", "--version");
	tool("rustc", "--version");
}
if (target === "windows") tool("dotnet", "--version");
if (target === "mac" || (target === "desktop" && process.platform === "darwin")) tool("xcrun", "--show-sdk-version");
if (["desktop", "mac", "windows"].includes(target)) {
	tool("curl", "--version");
	tool("tar", "--version");
}
check("lockfile", existsSync(join(root, "package-lock.json")), "package-lock.json");
const env = devEnv();
console.log(`Dev home ${env.ARGONIUM_HOME}   Gateway ${env.ARGONIUM_PORT}   Web ${env.ARGONIUM_WEB_PORT}`);
