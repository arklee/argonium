// Exercise the two actual Gateway entry points on the host architecture without staging a release.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const target = `${process.platform}-${process.arch}`;
if (process.argv[2]) assert.equal(target, process.argv[2], "Unexpected native Bun architecture");
// features.ts reads both flags at import time. Keep the experimental UI and tools disabled.
process.env.ARGONIUM_EXECUTION = "worker";
process.env.ARGONIUM_EXPERIMENTAL = "0";
const { bundleGateway } = await import("./bundle-gateway.mjs");
const root = resolve(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "argonium-worker-builds-"));
try {
	// Use a fresh module graph so the baseline reads the default build flags.
	const baseline = join(scratch, "inline");
	const defaults = { ...process.env, ARGONIUM_BUILD_OUT: baseline };
	delete defaults.ARGONIUM_EXECUTION;
	execFileSync(
		process.execPath,
		[
			"--no-env-file",
			"--no-install",
			"-e",
			'import { bundleGateway } from "./scripts/bundle-gateway.mjs"; bundleGateway(process.cwd(), process.env.ARGONIUM_BUILD_OUT);',
		],
		{ cwd: root, env: defaults, stdio: "inherit" },
	);
	const inline = readFileSync(join(baseline, "gateway/gateway.mjs"), "utf8");
	console.log(`${target} inline entry: ${Buffer.byteLength(inline)} bytes`);
	const markers = [
		"argonium.execution",
		"argonium.delivery",
		"argonium.sync.shared",
		"workers.status",
		"workers.retry",
		"Usage: argonium workers",
	];
	for (const marker of markers) assert(!inline.includes(marker), `Unexpected ${marker} in default build`);
	for (const aot of [false, true]) {
		const out = join(scratch, aot ? "aot" : "bundle");
		bundleGateway(root, out, { aot });
		const entry = aot
			? join(out, "bin", process.platform === "win32" ? "argonium.exe" : "argonium")
			: join(out, "gateway/gateway.mjs");
		console.log(`${target} ${aot ? "AOT" : "bundle"} entry: ${statSync(entry).size} bytes`);
		if (!aot) {
			const source = readFileSync(entry, "utf8");
			for (const marker of markers) assert(source.includes(marker), `Missing ${marker} in worker build`);
			for (const marker of ["browser.launch", "skydive.offer"]) assert(!source.includes(marker), marker);
		}
		const env = { ...process.env };
		delete env.ARGONIUM_VERIFY_EXECUTABLE;
		delete env.ARGONIUM_VERIFY_BUNDLE;
		env[aot ? "ARGONIUM_VERIFY_EXECUTABLE" : "ARGONIUM_VERIFY_BUNDLE"] = entry;
		execFileSync(process.execPath, ["--no-env-file", "packages/gateway/scripts/verify-pool.ts"], {
			cwd: root,
			env,
			stdio: "inherit",
		});
	}
} finally {
	rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
