import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { bundleGateway } from "../../scripts/bundle-gateway.mjs";
import { installNode } from "../../scripts/desktop-node.mjs";
import { installNativeUI } from "../../scripts/native-ui.mjs";

if (process.platform !== "darwin") throw new Error("The native Mac app requires macOS and the macOS 26+ SDK");
const here = import.meta.dirname;
const root = resolve(here, "../..");
const dist = join(here, "dist");
const name = "Argonium Native";
const staging = join(dist, "image");
const app = join(staging, `${name}.app`);
const target = join(dist, `${name}.app`);
const mac = join(app, "Contents/MacOS");
const res = join(app, "Contents/Resources");
const runtime = join(res, "runtime");
const web = join(runtime, "web/dist");
const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: "inherit" });
if (!process.argv.includes("--skip-web")) run("npm", ["run", "build"]);
rmSync(staging, { recursive: true, force: true });
mkdirSync(mac, { recursive: true });
mkdirSync(runtime, { recursive: true });
const sources = readdirSync(join(here, "Sources"))
	.filter((f) => f.endsWith(".swift"))
	.map((f) => join(here, "Sources", f));
run("xcrun", [
	"swiftc",
	"-O",
	"-swift-version",
	"5",
	"-target",
	`${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx14.0`,
	...sources,
	"-o",
	join(mac, "ArgoniumNative"),
]);
cpSync(join(here, "Info.plist"), join(app, "Contents/Info.plist"));
cpSync(join(root, "packages/desktop-tauri/src-tauri/icons/icon.icns"), join(res, "icon.icns"));
// Reuse an already verified archive across both desktop targets; no Rust tooling required.
installNode(runtime, join(root, "packages/desktop-tauri/dist"));
bundleGateway(root, runtime);
cpSync(join(root, "packages/web/dist"), web, { recursive: true });
// Only the app-scheme handler serves these three files. The gateway serves the unmodified Web build.
installNativeUI(web, res, here);
run("codesign", ["--force", "--sign", "-", app]);
run("codesign", ["--verify", "--strict", "--deep", app]);
if (process.argv.includes("--dmg")) {
	symlinkSync("/Applications", join(staging, "Applications"));
	run("hdiutil", [
		"create",
		"-ov",
		"-volname",
		name,
		"-srcfolder",
		staging,
		"-format",
		"UDZO",
		join(dist, `${name}.dmg`),
	]);
}
rmSync(target, { recursive: true, force: true });
renameSync(app, target);
rmSync(staging, { recursive: true, force: true });
console.log(target);
if (process.argv.includes("--open")) run("open", [target]);
