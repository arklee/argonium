import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildWeb } from "../../scripts/build.mjs";
import { bundleGateway } from "../../scripts/bundle-gateway.mjs";
import { installBun, installSearchTools } from "../../scripts/desktop-bun.mjs";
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

buildWeb(args.includes("--skip-web"));
rmSync(out, { recursive: true, force: true });
mkdirSync(runtime, { recursive: true });
const target = `win32-${arch}`;
installBun(runtime, target);
installSearchTools(runtime, target);
bundleGateway(root, runtime, { platform: "win32", arch });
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
