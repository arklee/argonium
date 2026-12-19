import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { installWindowsSandbox } from "./windows-sandbox.mjs";

// esbuild uses its server platform to resolve built-ins supported by Bun.
export function bundleGateway(root, out, { platform = process.platform, arch = process.arch, registry = false } = {}) {
	mkdirSync(join(out, "gateway"), { recursive: true });
	if (platform === "win32") installWindowsSandbox(join(out, "gateway"), arch);
	buildSync({
		entryPoints: [join(root, "packages/gateway/src/cli.ts")],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "es2023",
		outfile: join(out, "gateway/gateway.mjs"),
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
		outfile: join(out, "gateway/worker.js"),
	});
	if (registry) return; // The package manager installs quickjs-wasi.
	cpSync(
		fileURLToPath(import.meta.resolve("quickjs-wasi/quickjs.wasm")),
		join(out, "gateway/node_modules/quickjs-wasi/quickjs.wasm"),
	);
}
