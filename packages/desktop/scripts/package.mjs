/**
 * Build a self-contained desktop app in packages/desktop/dist: Electron, the web client, and the gateway bundled into
 * one file that Electron's own Node runs, so the computer needs no Node installed.
 *
 * The result is for this platform and architecture and is not signed for distribution (on macOS it gets an ad-hoc
 * signature, enough to run it here, and a .dmg to install from). Notarization and installing updates in place need
 * a signing identity and a place to host releases.
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildWeb, staging, version } from "../../../scripts/build.mjs";
import { bundleGateway } from "../../../scripts/bundle-gateway.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, "..");
const root = join(desktop, "../..");
const icons = join(root, "packages/desktop-tauri/src-tauri/icons");
const require = createRequire(import.meta.url);
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", cwd: root, ...options });
// Resolving the package metadata alone bypasses Electron's first-run runtime installer.
const executable = require("electron");
if (!existsSync(executable)) throw new Error(`Missing Electron runtime: ${executable}`);
const electronDist = process.platform === "darwin" ? join(dirname(executable), "../../..") : dirname(executable);
buildWeb(process.argv.includes("--skip-web"));

const out = join(desktop, "dist");
mkdirSync(out, { recursive: true });

let resources;
let product;
if (process.platform === "darwin") {
	product = join(staging, "electron/Argonium.app");
	mkdirSync(dirname(product), { recursive: true });
	rmSync(product, { recursive: true, force: true });
	// Symlinks inside the frameworks must stay symlinks.
	run("/bin/cp", ["-R", join(electronDist, "Electron.app"), product]);
	renameSync(join(product, "Contents/MacOS/Electron"), join(product, "Contents/MacOS/Argonium"));
	const plist = join(product, "Contents/Info.plist");
	const set = (key, value) => run("plutil", ["-replace", key, "-string", value, plist]);
	set("CFBundleExecutable", "Argonium");
	set("CFBundleName", "Argonium");
	set("CFBundleDisplayName", "Argonium");
	set("NSMicrophoneUsageDescription", "Transcribe speech into the message composer when you start voice input.");
	set("CFBundleIdentifier", "dev.argonium.desktop");
	set("CFBundleShortVersionString", version);
	set("CFBundleVersion", version);
	resources = join(product, "Contents/Resources");
	set("CFBundleIconFile", "icon.icns");
	cpSync(join(icons, "icon.icns"), join(resources, "icon.icns"));
} else {
	product = join(out, `Argonium-${process.platform}-${process.arch}`);
	rmSync(product, { recursive: true, force: true });
	cpSync(electronDist, product, { recursive: true, verbatimSymlinks: true });
	const binary = process.platform === "win32" ? "electron.exe" : "electron";
	renameSync(join(product, binary), join(product, binary.replace("electron", "argonium")));
	resources = join(product, "resources");
}
rmSync(join(resources, "default_app.asar"), { force: true });

const app = join(resources, "app");
bundleGateway(root, app);
if (process.platform !== "darwin") cpSync(join(icons, "icon.png"), join(app, "icon.png"));
cpSync(join(desktop, "src"), join(app, "src"), { recursive: true });
cpSync(join(root, "packages/web/dist"), join(app, "web"), { recursive: true });
writeFileSync(
	join(app, "package.json"),
	JSON.stringify(
		{ name: "argonium", productName: "Argonium", version, type: "module", main: "src/main.mjs" },
		null,
		"\t",
	),
);

if (process.platform === "darwin") run("codesign", ["--force", "--deep", "--sign", "-", product]);
console.log(`\nBuilt ${product}`);

// A disk image to hand around: the app next to a shortcut to /Applications.
if (process.platform === "darwin") {
	const stage = join(staging, "electron/dmg");
	rmSync(stage, { recursive: true, force: true });
	mkdirSync(stage);
	run("/bin/cp", ["-R", product, stage]);
	run("ln", ["-s", "/Applications", join(stage, "Applications")]);
	const image = join(out, `Argonium-${version}-${process.arch}.dmg`);
	run("hdiutil", ["create", "-volname", "Argonium", "-srcfolder", stage, "-ov", "-format", "UDZO", "-quiet", image]);
	rmSync(stage, { recursive: true, force: true });
	console.log(`Built ${image}`);
}
