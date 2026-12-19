// Only the standalone executor and its license are needed. No extra node-pty, native FFI or postinstall code.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const version = "1.3.0";
const digest = "E8JQKWf3D5E82lvrNF6UiCyR5NDjK7jXOokg7zZWWGmDhLTHZJ1K67Xr7XKgpfWimKEn82UJDPPHqca2WWzQ2Q==";
const cache = fileURLToPath(new URL("../packages/gateway/dist", import.meta.url));

export function installWindowsSandbox(destination, arch) {
	if (!["arm64", "x64"].includes(arch)) throw new Error("Unsupported MXC architecture");
	mkdirSync(cache, { recursive: true });
	const archive = join(cache, `mxc-sdk-${version}.tgz`);
	if (!existsSync(archive))
		execFileSync("curl", [
			"-fsSL",
			"--retry",
			"3",
			"--remove-on-error",
			"-o",
			archive,
			`https://registry.npmjs.org/@microsoft/mxc-sdk/-/mxc-sdk-${version}.tgz`,
		]);
	if (createHash("sha512").update(readFileSync(archive)).digest("base64") !== digest) {
		rmSync(archive);
		throw new Error("MXC SDK checksum mismatch");
	}
	mkdirSync(destination, { recursive: true });
	for (const [src, name] of [
		[`bin/${arch}/wxc-exec.exe`, "wxc-exec.exe"],
		["LICENSE.md", "MXC-LICENSE.md"],
	]) {
		const bytes = execFileSync("tar", ["-xOf", archive, `package/${src}`], { maxBuffer: 16 * 1024 * 1024 });
		writeFileSync(join(destination, name), bytes);
	}
}

if (import.meta.main || process.argv[1] === fileURLToPath(import.meta.url))
	installWindowsSandbox(cache, process.argv[2] ?? process.arch);
