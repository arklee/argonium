import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	createReadStream,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, version } from "./build.mjs";

export const targets = ["darwin-arm64", "win32-x64", "win32-arm64", "linux-x64", "linux-arm64"];
const formats = { darwin: { dmg: "dmg" }, win32: { nsis: "exe" }, linux: { deb: "deb", appimage: "AppImage" } };
const variants = ["desktop", "client"];
const out = join(root, "dist/release");
const platform = process.platform;
const host = `${platform}-${process.arch}`;
const gateway = (target, offline) => `argonium-gateway-${version}-${offline ? "offline-" : ""}${target}`;
const desktop = (variant, target, ext) => `argonium-${variant}-${version}-${target}.${ext}`;

export function validateTag(tag) {
	assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/);
	assert.equal(tag, `v${version}`, "Release tag must match package.json");
	const dir = join(root, "packages/desktop-tauri");
	for (const file of ["package.json", "../gateway/package.json"])
		assert.equal(JSON.parse(readFileSync(join(dir, file), "utf8")).version, version, file);
	const cargo = readFileSync(join(dir, "src-tauri/Cargo.toml"), "utf8");
	assert.equal(cargo.match(/^version = "([^"]+)"/m)?.[1], version, "Cargo.toml version");
}

export function expected(target) {
	assert(targets.includes(target), target);
	return [
		...variants.flatMap((v) => Object.values(formats[target.split("-")[0]]).map((ext) => desktop(v, target, ext))),
		...[false, true].map((offline) => `${gateway(target, offline)}.tar.gz`),
	];
}

export async function checksums(dir, required) {
	const names = readdirSync(dir).sort();
	assert.deepEqual(names, [...required].sort(), "Unexpected or missing release assets");
	const lines = [];
	for (const name of names) {
		const path = join(dir, name);
		assert(statSync(path).size > 0, name);
		const hash = createHash("sha256");
		for await (const chunk of createReadStream(path)) hash.update(chunk);
		lines.push(`${hash.digest("hex")}  ${name}`);
	}
	writeFileSync(join(dir, "SHA256SUMS"), `${lines.join("\n")}\n`);
}

// Windows can keep the extracted bun.exe or its working directory locked briefly
// after the package probe exits. Retry cleanup only, never the probe or the build.
export function removeArchiveStage(stage, remove = rmSync, sleep = Bun.sleepSync) {
	for (let attempt = 0; ; attempt++) {
		try {
			remove(stage, { recursive: true, force: true });
			return;
		} catch (error) {
			if (attempt >= 6 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error;
			sleep(100 * 2 ** attempt);
		}
	}
}

function build(target) {
	assert.equal(host, target, "Runner must match target");
	assert(targets.includes(host));
	const bun = (...args) => execFileSync(process.execPath, ["--no-env-file", ...args], { cwd: root, stdio: "inherit" });
	const bundle = join(root, "packages/desktop-tauri/src-tauri/target/release/bundle");
	mkdirSync(out, { recursive: true });
	assert.equal(readdirSync(out).length, 0, "Use a fresh release directory");
	for (const offline of [false, true]) {
		bun("run", offline ? "package:gateway:offline" : "package:gateway", "--skip-web");
		const name = gateway(host, offline);
		const archive = `${name}.tar.gz`;
		renameSync(join(root, "dist", archive), join(out, archive));
		const stage = mkdtempSync(join(tmpdir(), "argonium archive "));
		try {
			execFileSync("tar", ["-xzf", join(out, archive), "-C", stage]);
			bun("packages/gateway/scripts/verify-package.ts", join(stage, name), ...(offline ? ["--offline"] : []));
		} finally {
			removeArchiveStage(stage);
		}
	}
	const bundles = Object.keys(formats[platform]).filter((name) => name !== "appimage");
	if (platform === "darwin") bundles.unshift("app");
	for (const variant of variants) {
		bun("run", `package:${variant}`, "--skip-web", "--bundles", bundles.join(","));
		for (const [subdir, ext] of Object.entries(formats[platform])) {
			if (subdir === "appimage") {
				execFileSync(
					"bash",
					[
						join(root, "scripts/appimage.sh"),
						join(out, desktop(variant, host, "deb")),
						join(out, desktop(variant, host, ext)),
					],
					{ stdio: "inherit" },
				);
				continue;
			}
			const folder = join(bundle, subdir);
			const files = readdirSync(folder).filter((f) => f.endsWith(`.${ext}`));
			assert.equal(files.length, 1, `Expected one ${ext} installer in ${folder}`);
			renameSync(join(folder, files[0]), join(out, desktop(variant, host, ext)));
		}
	}
	assert.deepEqual(readdirSync(out).sort(), expected(host).sort());
}

if (import.meta.main) {
	const [mode, arg] = process.argv.slice(2);
	if (mode === "version") validateTag(arg ?? `v${version}`);
	else if (mode === "build") build(arg);
	else if (mode === "checksums") await checksums(out, targets.flatMap(expected));
	else throw new Error("Expected version, build or checksums");
}
