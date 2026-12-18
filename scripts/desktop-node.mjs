import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

// Use the upstream standalone binary, even on machines whose node links to Homebrew libraries.
export function installNode(runtime, dist, platform = process.platform, arch = process.arch) {
	const windows = platform === "win32";
	mkdirSync(dist, { recursive: true });
	const run = (file, args, cwd = dist) => execFileSync(file, args, { cwd, stdio: "inherit" });
	const checksums = {
		"darwin-arm64": "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
		"darwin-x64": "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
		"linux-arm64": "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
		"linux-x64": "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
		"win-arm64": "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
		"win-x64": "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
	};
	const target = `${windows ? "win" : platform}-${arch}`;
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
