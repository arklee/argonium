import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { bundleGateway } from "../../scripts/bundle-gateway.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../..");
const dist = join(here, "dist");
const runtime = join(here, "src-tauri/runtime");
const [variant, ...args] = process.argv.slice(2);
if (!["desktop", "client"].includes(variant)) throw new Error("Expected desktop or client");
const full = variant === "desktop";
const windows = process.platform === "win32";
// rustup may have installed Cargo without editing a shell startup file.
const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
process.env.PATH = [process.env.PATH, cargoBin].join(delimiter);
const run = (bin, args, cwd = here) => execFileSync(bin, args, { cwd, stdio: "inherit" });

// Use the upstream standalone binary, even on machines whose node links to Homebrew libraries.
function installNode() {
	const checksums = {
		"darwin-arm64": "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
		"darwin-x64": "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
		"linux-arm64": "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
		"linux-x64": "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
		"win-arm64": "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
		"win-x64": "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
	};
	const target = `${windows ? "win" : process.platform}-${process.arch}`;
	if (!checksums[target]) throw new Error(`No Node runtime for ${target}`);
	const base = `node-v24.24.0-${target}`;
	const name = base + (windows ? ".zip" : ".tar.gz");
	const archive = join(dist, name);
	if (!existsSync(archive))
		run("curl", [
			"-fSL",
			"--retry",
			"3",
			"--remove-on-error",
			"-o",
			archive,
			`https://nodejs.org/dist/v24.24.0/${name}`,
		]);
	if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== checksums[target]) {
		rmSync(archive);
		throw new Error("Node archive checksum mismatch");
	}
	run(
		"tar",
		["-xf", archive, "--strip-components", "1", `${base}/LICENSE`, base + (windows ? "/node.exe" : "/bin/node")],
		runtime,
	);
}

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
	installNode();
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
