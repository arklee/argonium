import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { root } from "./build.mjs";
import { devEnv } from "./dev-env.mjs";

const target = process.argv[2] ?? "web";
if (!["web", "desktop"].includes(target)) {
	throw new Error("Choose web or desktop");
}
function check(label, ok, detail) {
	console.log(`${ok ? "OK" : "FAIL"}  ${label}  ${detail}`);
	if (!ok) process.exitCode = 1;
}
function tool(command, ...args) {
	const result = spawnSync(command, args, { encoding: "utf8", timeout: 10000 });
	check(command, result.status === 0, (result.stdout || result.stderr || result.error?.message || "").split("\n")[0]);
}
check("Bun", Bun.semver.satisfies(Bun.version, ">=1.4.5") && typeof Bun.Terminal === "function", Bun.version);
const require = createRequire(import.meta.url);
const deps = ["typescript", "esbuild", "@biomejs/biome/package.json", "vite"];
if (target === "desktop") deps.push("@tauri-apps/cli/tauri.js");
for (const dep of deps) {
	try {
		require.resolve(dep);
		console.log(`OK  ${dep}`);
	} catch {
		check(dep, false, "Run bun install --frozen-lockfile");
	}
}
if (target === "desktop") {
	process.env.PATH += delimiter + join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
	tool("cargo", "--version");
	tool("rustc", "--version");
	if (process.platform === "darwin") tool("xcrun", "--show-sdk-version");
	tool("curl", "--version");
	tool("tar", "--version");
}
check("lockfile", existsSync(join(root, "bun.lock")), "bun.lock");
const env = devEnv();
console.log(`Dev home ${env.ARGONIUM_HOME}   Gateway ${env.ARGONIUM_PORT}   Web ${env.ARGONIUM_WEB_PORT}`);
