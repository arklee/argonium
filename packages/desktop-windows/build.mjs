import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildWeb } from "../../scripts/build.mjs";
import { bundleGateway } from "../../scripts/bundle-gateway.mjs";
import { installNode } from "../../scripts/desktop-node.mjs";
import { devEnv } from "../../scripts/dev-env.mjs";
import { installNativeUI } from "../../scripts/native-ui.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../..");
const dist = join(here, "dist");
const args = process.argv.slice(2);
const arch = args.includes("--arch") ? args[args.indexOf("--arch") + 1] : process.arch;
if (!["arm64", "x64"].includes(arch)) throw new Error("Use --arch x64 or --arch arm64");
const rid = `win-${arch}`;
const out = join(dist, rid);
const runtime = join(out, "runtime");
const web = join(runtime, "web/dist");
const ui = join(out, "ui");
const run = (file, argv, cwd = root) => execFileSync(file, argv, { cwd, stdio: "inherit" });

// npm omits foreign optional dependencies on cross builds. Only unpack the exact locked PTY.
function terminal() {
	const name = `node_modules/@lydell/node-pty-win32-${arch}`;
	if (existsSync(join(root, name))) return join(root, name);
	const pkg = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages[name];
	const archive = join(dist, `pty-${rid}-${pkg.version}.tgz`);
	if (!existsSync(archive)) run("curl", ["-fsSL", "--retry", "3", "--remove-on-error", "-o", archive, pkg.resolved]);
	if (`sha512-${createHash("sha512").update(readFileSync(archive)).digest("base64")}` !== pkg.integrity) {
		rmSync(archive);
		throw new Error("PTY archive checksum mismatch");
	}
	const folder = join(dist, `pty-${rid}`);
	rmSync(folder, { recursive: true, force: true });
	mkdirSync(folder);
	run("tar", ["-xf", archive, "--strip-components", "1"], folder);
	return folder;
}

buildWeb(args.includes("--skip-web"));
rmSync(out, { recursive: true, force: true });
mkdirSync(runtime, { recursive: true });
installNode(runtime, join(root, "packages/desktop-tauri/dist"), "win32", arch);
bundleGateway(root, runtime, { platform: "win32", arch, nativeDir: terminal() });
cpSync(join(root, "packages/web/dist"), web, { recursive: true });
cpSync(web, ui, { recursive: true });
installNativeUI(web, ui, here);
run("dotnet", [
	"publish",
	join(here, "Argonium.csproj"),
	"-c",
	"Release",
	"-r",
	rid,
	"--self-contained",
	"true",
	"-o",
	out,
]);
if (args.includes("--zip")) {
	const zip = join(dist, `Argonium-${rid}.zip`);
	rmSync(zip, { force: true });
	if (process.platform === "win32") run("tar", ["-acf", zip, rid], dist);
	else run("zip", ["-qr", zip, rid], dist);
	console.log(zip);
}
if (args.includes("--open")) {
	Object.assign(process.env, devEnv(), { ARGONIUM_NATIVE_DEV: "1" });
	run(join(out, "Argonium.exe"), []);
}
