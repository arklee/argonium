import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { installBunLicense } from "./desktop-bun.mjs";
import { experimental, withWorker } from "./features.ts";
import { installWindowsSandbox } from "./windows-sandbox.mjs";

// esbuild uses its server platform to resolve built-ins supported by Bun.
export function bundleGateway(
	root,
	out,
	{ platform = process.platform, arch = process.arch, registry = false, aot = false } = {},
) {
	if (aot && (registry || platform !== process.platform || arch !== process.arch))
		throw new Error("AOT requires a local build for the host platform.");
	if (platform === "win32") installWindowsSandbox(join(out, "gateway"), arch);
	if (!aot) {
		// The child Bun loads plugins dynamically. Keep the unmodified host and its license together.
		cpSync(join(root, "packages/gateway/vendor/magpie"), join(out, "gateway/magpie"), { recursive: true });
		return bundleModules(root, join(out, "gateway"), registry, false);
	}
	if (Bun.version !== "1.5.0") throw new Error("Build the AOT gateway with Bun 1.5.0.");
	installBunLicense(out);
	mkdirSync(join(out, "bin"), { recursive: true });
	const stage = mkdtempSync(join(tmpdir(), "argonium-aot-"));
	try {
		bundleModules(root, stage, false, true);
		// Include the dynamically launched Worker and its WASM without allowing code loads from disk.
		const executable = join(out, "bin", platform === "win32" ? "argonium.exe" : "argonium");
		execFileSync(
			process.execPath,
			[
				"--no-env-file",
				"--no-install",
				"compile",
				"gateway.mjs",
				"worker.js",
				"--asset=node_modules/quickjs-wasi/quickjs.wasm",
				"--no-compile-autoload-dotenv",
				"--no-compile-autoload-bunfig",
				"--outfile",
				executable,
			],
			{ cwd: stage, stdio: "inherit" },
		);
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

function bundleModules(root, dir, registry, aot) {
	mkdirSync(dir, { recursive: true });
	buildSync({
		entryPoints: [join(root, "packages/gateway/src/cli.ts")],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "es2023",
		outfile: join(dir, "gateway.mjs"),
		define: {
			ARGONIUM_AOT: String(aot),
			ARGONIUM_WITH_WORKER: String(withWorker),
			"process.env.ARGONIUM_EXPERIMENTAL": JSON.stringify(experimental ? "1" : "0"),
		},
		banner: {
			js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
		},
		logLevel: "warning",
	});
	// Codemode resolves its worker relative to import.meta.url and its WASM via require.resolve.
	buildSync({
		entryPoints: [fileURLToPath(import.meta.resolve("@earendil-works/pi-codemode/worker"))],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "es2023",
		outfile: join(dir, "worker.js"),
	});
	if (registry) return; // The package manager installs quickjs-wasi.
	cpSync(
		fileURLToPath(import.meta.resolve("quickjs-wasi/quickjs.wasm")),
		join(dir, "node_modules/quickjs-wasi/quickjs.wasm"),
	);
}
