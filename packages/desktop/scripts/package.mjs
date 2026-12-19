/**
 * Build a self-contained desktop app in packages/desktop/dist: Electron, the web client, and the gateway bundled into
 * one file that Electron's own Node runs, so the computer needs no Node installed.
 *
 * The result is for this platform and architecture and is not signed for distribution (on macOS it gets an ad-hoc
 * signature, enough to run it here, and a .dmg to install from). Notarization and installing updates in place need
 * a signing identity and a place to host releases.
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installWindowsSandbox } from "../../../scripts/windows-sandbox.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, "..");
const root = join(desktop, "../..");
const icons = join(root, "packages/desktop-tauri/src-tauri/icons");
const require = createRequire(import.meta.url);
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", cwd: root, ...options });
const { version } = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));

run("npm", ["run", "build", "-w", "@argonium/web"]);

const electronDist = join(dirname(require.resolve("electron/package.json")), "dist");
const out = join(desktop, "dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let resources;
let product;
if (process.platform === "darwin") {
	product = join(out, "Argonium.app");
	// Symlinks inside the frameworks must stay symlinks.
	run("cp", ["-R", join(electronDist, "Electron.app"), product]);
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
	cpSync(electronDist, product, { recursive: true, verbatimSymlinks: true });
	const binary = process.platform === "win32" ? "electron.exe" : "electron";
	renameSync(join(product, binary), join(product, binary.replace("electron", "argonium")));
	resources = join(product, "resources");
}
rmSync(join(resources, "default_app.asar"), { force: true });

const app = join(resources, "app");
mkdirSync(join(app, "gateway"), { recursive: true });
if (process.platform === "win32") installWindowsSandbox(join(app, "gateway"), process.arch);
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

run(join(root, "node_modules/.bin/esbuild"), [
	join(root, "packages/gateway/src/cli.ts"),
	"--bundle",
	"--platform=node",
	"--format=esm",
	"--target=node24",
	`--outfile=${join(app, "gateway/gateway.mjs")}`,
	// A native module: shipped next to the bundle.
	"--external:@lydell/node-pty",
	"--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
	"--log-level=warning",
]);
const pty = join(root, "node_modules/@lydell");
for (const name of ["node-pty", `node-pty-${process.platform}-${process.arch}`]) {
	if (!existsSync(join(pty, name)))
		throw new Error(`Missing ${name}: the terminal's native module for this platform is not installed.`);
	cpSync(join(pty, name), join(app, "gateway/node_modules/@lydell", name), { recursive: true });
}

if (process.platform === "darwin") run("codesign", ["--force", "--deep", "--sign", "-", product]);
console.log(`\nBuilt ${product}`);

// A disk image to hand around: the app next to a shortcut to /Applications.
if (process.platform === "darwin") {
	const stage = join(out, "dmg");
	mkdirSync(stage);
	run("cp", ["-R", product, stage]);
	run("ln", ["-s", "/Applications", join(stage, "Applications")]);
	const image = join(out, `Argonium-${version}-${process.arch}.dmg`);
	run("hdiutil", ["create", "-volname", "Argonium", "-srcfolder", stage, "-ov", "-format", "UDZO", "-quiet", image]);
	rmSync(stage, { recursive: true, force: true });
	console.log(`Built ${image}`);
}
