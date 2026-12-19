import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { staging as buildDir, buildWeb, version } from "../../scripts/build.mjs";
import { bundleGateway } from "../../scripts/bundle-gateway.mjs";
import { installBun, installSearchTools } from "../../scripts/desktop-bun.mjs";
import { devEnv } from "../../scripts/dev-env.mjs";
import { installNativeUI } from "../../scripts/native-ui.mjs";

if (process.platform !== "darwin") throw new Error("The native Mac app requires macOS and the macOS 26+ SDK");
const here = import.meta.dirname;
const root = resolve(here, "../..");
const dist = join(here, "dist");
const dev = process.argv.includes("--open");
const name = dev ? "Argonium Native Dev" : "Argonium Native";
const staging = join(buildDir, dev ? "native-dev-image" : "native-image");
const app = join(staging, `${name}.app`);
const target = join(buildDir, `${name}.app`);
const mac = join(app, "Contents/MacOS");
const res = join(app, "Contents/Resources");
const runtime = join(res, "runtime");
const web = join(runtime, "web/dist");
const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: "inherit" });
buildWeb(process.argv.includes("--skip-web"));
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
const plist = join(app, "Contents/Info.plist");
cpSync(join(here, "Info.plist"), plist);
run("plutil", ["-replace", "CFBundleShortVersionString", "-string", version, plist]);
if (dev) {
	run("plutil", ["-replace", "CFBundleIdentifier", "-string", "dev.argonium.native.dev", plist]);
	run("plutil", ["-replace", "CFBundleName", "-string", name, plist]);
}
cpSync(join(root, "packages/desktop-tauri/src-tauri/icons/icon.icns"), join(res, "icon.icns"));
// Reuse an already verified archive across both desktop targets; no Rust tooling required.
const runtimeTarget = `darwin-${process.arch}`;
installBun(runtime, runtimeTarget);
installSearchTools(runtime, runtimeTarget);
bundleGateway(root, runtime);
cpSync(join(root, "packages/web/dist"), web, { recursive: true });
// Only the app-scheme handler serves these three files. The gateway serves the unmodified Web build.
installNativeUI(web, res, here);
run("codesign", ["--force", "--sign", "-", app]);
run("codesign", ["--verify", "--strict", "--deep", app]);
if (process.argv.includes("--dmg")) {
	mkdirSync(dist, { recursive: true });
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
if (dev) {
	Object.assign(process.env, devEnv());
	run(join(target, "Contents/MacOS/ArgoniumNative"), []);
}
