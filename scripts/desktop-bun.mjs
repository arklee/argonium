import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { root } from "./build.mjs";
import assets from "./runtime-assets.json" with { type: "json" };

const cache = join(root, "packages/gateway/dist/runtime-cache");
const bunLicense = {
	url: "https://raw.githubusercontent.com/oven-sh/bun/bun-v1.5.0/LICENSE.md",
	integrity: "sha256-FvJDA88Ju+pTIzmYLXZpPhJvyLqoYjgnlBn6hpJusf8=",
};

// Integrity comes from npm dist.integrity or the upstream GitHub release asset digest.
// Check cached archives too, before passing any bytes to tar.
function verified({ url, integrity }, name = basename(url)) {
	mkdirSync(cache, { recursive: true });
	const path = join(cache, name);
	const fresh = !existsSync(path);
	const file = fresh ? `${path}.${process.pid}` : path;
	try {
		if (fresh)
			execFileSync("curl", ["-fsSL", "--retry", "3", "--max-time", "180", "-o", file, url], { stdio: "inherit" });
		const [algorithm, digest] = integrity.split("-");
		if (createHash(algorithm).update(readFileSync(file)).digest("base64") !== digest)
			throw new Error(`Checksum mismatch for ${file}. Clear the cached file and rebuild.`);
		if (fresh) renameSync(file, path);
		return path;
	} finally {
		if (fresh) rmSync(file, { force: true });
	}
}

function extract(archive, member, dest) {
	const bytes = execFileSync("tar", ["-xOf", archive, member], { maxBuffer: 256 * 1024 * 1024 });
	if (!bytes.length) throw new Error(`Empty archive member: ${member}`);
	mkdirSync(dirname(dest), { recursive: true });
	writeFileSync(dest, bytes);
}

function targetAssets(target) {
	if (!Object.hasOwn(assets, target)) throw new Error(`Unsupported runtime target: ${target}`);
	return assets[target];
}

export function installSearchTools(runtime, target) {
	const pins = targetAssets(target);
	for (const name of ["rg", "fd"]) {
		const archive = verified(pins[name]);
		const dir = basename(archive).replace(/\.(tar\.gz|zip)$/, "");
		const binary = name + (target.startsWith("win32-") ? ".exe" : "");
		const dest = join(runtime, "tools", binary);
		extract(archive, `${dir}/${binary}`, dest);
		chmodSync(dest, 0o755);
		extract(archive, `${dir}/LICENSE-MIT`, join(runtime, "licenses", `${name}-MIT.txt`));
	}
}

export function installBunLicense(runtime) {
	mkdirSync(join(runtime, "licenses"), { recursive: true });
	copyFileSync(verified(bunLicense, "bun-1.5.0-LICENSE.md"), join(runtime, "licenses/bun.md"));
}

export function installBun(runtime, target, executable) {
	const pins = targetAssets(target);
	const config = join(runtime, "bunfig.toml");
	installBunLicense(runtime);
	writeFileSync(config, '[install]\nauto = "disable"\n');
	const windows = target.startsWith("win32-");
	const dest = join(runtime, windows ? "bun.exe" : "bin/bun");
	mkdirSync(dirname(dest), { recursive: true });
	if (executable) {
		const path = execFileSync(
			executable,
			["--no-env-file", "--no-install", `--config=${config}`, "-e", "console.log(process.execPath)"],
			{ encoding: "utf8" },
		).trim();
		copyFileSync(path, dest);
	} else {
		extract(verified(pins.bun), windows ? "package/bin/bun.exe" : "package/bin/bun", dest);
	}
	chmodSync(dest, 0o755);
	if (target === `${process.platform}-${process.arch}`) {
		const info = execFileSync(
			dest,
			[
				"--no-env-file",
				"--no-install",
				`--config=${config}`,
				"-e",
				'console.log([Bun.version, process.platform, process.arch, typeof Bun.Terminal].join("-"))',
			],
			{ cwd: runtime, encoding: "utf8" },
		).trim();
		if (info !== `1.5.0-${target}-function`)
			throw new Error(`Expected Bun 1.5.0 with Terminal for ${target}, got ${info}`);
	}
}
