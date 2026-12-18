import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { bundleGateway } from "../../scripts/bundle-gateway.mjs";
import { installNode } from "../../scripts/desktop-node.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../..");
const dist = join(here, "dist");
const runtime = join(here, "src-tauri/runtime");
const [variant, ...args] = process.argv.slice(2);
if (!["desktop", "client"].includes(variant)) throw new Error("Expected desktop or client");
const full = variant === "desktop";
// rustup may have installed Cargo without editing a shell startup file.
const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
process.env.PATH = [process.env.PATH, cargoBin].join(delimiter);
const run = (bin, args, cwd = here) => execFileSync(bin, args, { cwd, stdio: "inherit" });

if (!args.includes("--skip-web")) {
	if (process.env.npm_execpath)
		run(process.execPath, [process.env.npm_execpath, "run", "build", "-w", "@argonium/web"], root);
	else run("npm", ["run", "build", "-w", "@argonium/web"], root);
}
const web = join(dist, "web");
rmSync(web, { recursive: true, force: true });
cpSync(join(root, "packages/web/dist"), web, { recursive: true });
if (full) {
	rmSync(runtime, { recursive: true, force: true });
	mkdirSync(runtime, { recursive: true });
	installNode(runtime, dist);
	bundleGateway(root, runtime);
	cpSync(web, join(runtime, "web/dist"), { recursive: true });
}
// Only the native window gets this entrypoint. Browsers served by the gateway get the unmodified build.
const index = join(web, "index.html");
const html = readFileSync(index, "utf8");
const entry = html.match(/<script type="module"[^>]* src="(\/assets\/[^"]+\.js)"><\/script>/);
if (!entry) throw new Error("Could not locate the Vite entry module");
writeFileSync(index, html.replace(entry[0], `<script type="module" src="/host.js" data-entry="${entry[1]}"></script>`));
buildSync({ entryPoints: [join(here, "host.js")], bundle: true, format: "esm", outfile: join(web, "host.js") });

const config = `src-tauri/${variant}.json`;
const features = full ? ["--features", "bundled-gateway"] : [];
if (args.includes("--prepare")) process.exit(0);
if (args.includes("--package")) {
	const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
	run(process.execPath, [
		cli,
		"build",
		"--config",
		config,
		...features,
		...args.filter((a) => !["--package", "--skip-web"].includes(a)),
	]);
} else {
	process.env.TAURI_CONFIG = readFileSync(join(here, config), "utf8");
	run(
		"cargo",
		["run", "--locked", ...features, "--", ...args.filter((a) => a !== "--skip-web")],
		join(here, "src-tauri"),
	);
}
