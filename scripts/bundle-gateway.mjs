import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { installWindowsSandbox } from "./windows-sandbox.mjs";

// Both the standalone archive and desktop runtime ship exactly the target platform's terminal binary.
export function bundleGateway(root, out, { platform = process.platform, arch = process.arch, nativeDir } = {}) {
	mkdirSync(join(out, "gateway"), { recursive: true });
	if (platform === "win32") installWindowsSandbox(join(out, "gateway"), arch);
	buildSync({
		entryPoints: [join(root, "packages/gateway/src/cli.ts")],
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node22",
		outfile: join(out, "gateway/gateway.mjs"),
		external: ["@lydell/node-pty"],
		banner: {
			js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
		},
		logLevel: "warning",
	});
	const pty = join(root, "node_modules/@lydell");
	for (const module of ["node-pty", `node-pty-${platform}-${arch}`]) {
		const source = module !== "node-pty" && nativeDir ? nativeDir : join(pty, module);
		if (!existsSync(source))
			throw new Error(`Missing ${module}: the terminal's native module for this platform is not installed.`);
		cpSync(source, join(out, "gateway/node_modules/@lydell", module), { recursive: true });
	}
}
