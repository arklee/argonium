import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { buildWeb, staging } from "../../scripts/build.mjs";
import { bundleGateway } from "../../scripts/bundle-gateway.mjs";
import { installBun, installSearchTools } from "../../scripts/desktop-bun.mjs";
import { devEnv } from "../../scripts/dev-env.mjs";
import { experimental, featureDefines } from "../../scripts/features.ts";

const here = import.meta.dirname;
const root = resolve(here, "../..");
const dist = join(here, "dist");
const runtime = join(here, "src-tauri/runtime");
const [variant, ...args] = process.argv.slice(2);
if (!["desktop", "client"].includes(variant)) throw new Error("Expected desktop or client");
const full = variant === "desktop";
const aot = args.includes("--aot");
if (aot && !full) throw new Error("The pure client does not contain a gateway.");
// rustup may have installed Cargo without editing a shell startup file.
const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
process.env.PATH = [process.env.PATH, cargoBin].join(delimiter);
const run = (bin, args, cwd = here) => execFileSync(bin, args, { cwd, stdio: "inherit" });

buildWeb(args.includes("--skip-web"));
const web = join(dist, "web");
rmSync(web, { recursive: true, force: true });
const webSource = join(root, "packages/web/dist");
// The native WebView reads the originals. Only the HTTP server needs precompressed variants.
cpSync(webSource, web, { recursive: true, filter: (file) => !/\.(br|gz)$/.test(file) });
if (full) {
	rmSync(runtime, { recursive: true, force: true });
	mkdirSync(runtime, { recursive: true });
	const target = `${process.platform}-${process.arch}`;
	if (!aot) installBun(runtime, target, process.env.ARGONIUM_DESKTOP_BUN);
	installSearchTools(runtime, target);
	bundleGateway(root, runtime, { aot });
	cpSync(webSource, join(runtime, "web/dist"), { recursive: true });
}
// Only the native window gets this entrypoint. Browsers served by the gateway get the unmodified build.
const index = join(web, "index.html");
const html = readFileSync(index, "utf8");
const entry = html.match(/<script type="module"[^>]* src="(\/assets\/[^"]+\.js)"><\/script>/);
if (!entry) throw new Error("Could not locate the Vite entry module");
writeFileSync(index, html.replace(entry[0], `<script type="module" src="/host.js" data-entry="${entry[1]}"></script>`));
buildSync({
	entryPoints: [join(here, "host.ts")],
	bundle: true,
	define: featureDefines,
	minifySyntax: true,
	format: "esm",
	outfile: join(web, "host.js"),
});

const config = `src-tauri/${variant}.json`;
const enabled = full ? [aot ? "aot-gateway" : "bundled-gateway"] : [];
if (experimental) enabled.push("experimental");
const features = enabled.length ? ["--features", enabled.join(",")] : [];
if (args.includes("--prepare")) process.exit(0);
if (args.includes("--package")) {
	const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
	run(process.execPath, [
		cli,
		"build",
		"--config",
		config,
		...features,
		...args.filter((a) => !["--package", "--skip-web", "--aot"].includes(a)),
	]);
	// Keep the raw bundles available for smoke tests, out of Spotlight's application list.
	if (process.platform === "darwin" && !args.includes("--no-bundle") && !process.env.CARGO_TARGET_DIR) {
		const profile = args.includes("--debug") ? "debug" : "release";
		const name = full ? "Argonium.app" : "Argonium Client.app";
		const source = join(here, "src-tauri/target", profile, "bundle/macos", name);
		const dest = join(staging, "tauri", profile, aot ? "aot" : "", name);
		if (existsSync(source)) {
			mkdirSync(dirname(dest), { recursive: true });
			rmSync(dest, { recursive: true, force: true });
			renameSync(source, dest);
			console.log(`Staged ${dest}`);
		}
	}
} else {
	Object.assign(process.env, devEnv());
	const base = JSON.parse(readFileSync(join(here, "src-tauri/tauri.conf.json"), "utf8"));
	const dev = JSON.parse(readFileSync(join(here, config), "utf8"));
	dev.identifier = `${dev.identifier ?? base.identifier}.dev`;
	dev.productName = `${dev.productName ?? base.productName} Dev`;
	process.env.TAURI_CONFIG = JSON.stringify(dev);
	run(
		"cargo",
		["run", "--locked", ...features, "--", ...args.filter((a) => !["--skip-web", "--aot"].includes(a))],
		join(here, "src-tauri"),
	);
}
