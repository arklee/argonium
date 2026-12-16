/**
 * Holding a command to its policy, by the operating system: Seatbelt on macOS, Bubblewrap on Linux. Applied where a
 * process is launched and nowhere else, so everything it starts inherits it and it holds for the process's life.
 *
 * Where there is no working backend nothing is enforced, and says so: the approval gate then asks as it did before
 * (permissions.ts). A backend that is there but fails to start a command fails that command; nothing is ever rerun
 * outside the sandbox without the user being asked.
 */

import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import type { SandboxSupport } from "@argonium/shared";
import type { ExecPolicy } from "./policy.ts";
import { within } from "./policy.ts";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface Sandbox {
	support: SandboxSupport;
	/** Whether commands are held to their policy at all. */
	enforces: boolean;
	/** The command as it should be started under `policy`; itself when the policy asks for nothing. */
	confine(argv: readonly string[], policy: ExecPolicy): { argv: string[]; sandboxed: boolean };
}

const NONE = (reason: string): Sandbox => ({
	support: { supported: false, reason },
	enforces: false,
	confine: (argv) => ({ argv: [...argv], sandboxed: false }),
});

/** Double quotes and backslashes are the only characters a profile string escapes; JSON does the same. */
const quoted = (value: string) => JSON.stringify(value);

export function seatbeltProfile(policy: ExecPolicy): string {
	// Later rules win.
	const lines = [
		"(version 1)",
		"(allow default)",
		"(deny file-write*)",
		...["/dev/null", "/dev/tty", "/dev/dtracehelper"].map((path) => `(allow file-write* (literal ${quoted(path)}))`),
		...policy.writableRoots.map((root) => `(allow file-write* (subpath ${quoted(root)}))`),
		...policy.writeDeny.map((path) => `(deny file-write* (subpath ${quoted(path)}))`),
		...policy.readDeny.map((path) => `(deny file-read* file-write* (subpath ${quoted(path)}))`),
	];
	return lines.join("\n");
}

const kindOf = (path: string) => {
	try {
		return statSync(path).isDirectory() ? "dir" : "file";
	} catch {
		return undefined;
	}
};

export function bwrapArgs(policy: ExecPolicy): string[] {
	const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--die-with-parent"];
	for (const root of policy.writableRoots) if (kindOf(root) === "dir") args.push("--bind", root, root);
	for (const path of policy.writeDeny) {
		// Only what exists can be mounted over; a missing folder below a writable root is made read-only once it is there
		// by the next command, which is as early as it can matter.
		if (kindOf(path) && policy.writableRoots.some((root) => within(path, root))) args.push("--ro-bind", path, path);
	}
	for (const path of policy.readDeny) {
		const kind = kindOf(path);
		if (kind === "dir") args.push("--tmpfs", path, "--remount-ro", path);
		else if (kind === "file") args.push("--ro-bind", "/dev/null", path);
	}
	return args;
}

function probe(program: string, args: string[]): string | undefined {
	const result = spawnSync(program, args, { timeout: 5000, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
	if (result.error) return result.error.message;
	if (result.status !== 0) return result.stderr?.trim() || `exited with code ${result.status}`;
	return undefined;
}

export function openSandbox(setting: "auto" | "off" = "auto", platform: string = process.platform): Sandbox {
	if (setting === "off") return NONE("The sandbox is turned off (ARGONIUM_SANDBOX=off).");
	if (platform === "darwin") {
		if (!existsSync(SANDBOX_EXEC)) return NONE(`${SANDBOX_EXEC} is missing.`);
		// Fails when the gateway itself runs inside a sandbox: one cannot be started from within another.
		const failure = probe(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", "--", "/usr/bin/true"]);
		if (failure) return NONE(`macOS Seatbelt cannot be used here: ${failure}`);
		return {
			support: { supported: true, mechanism: "seatbelt", enforcement: "full", networkIsolation: false },
			enforces: true,
			confine: (argv, policy) =>
				policy.mode === "full-access"
					? { argv: [...argv], sandboxed: false }
					: { argv: [SANDBOX_EXEC, "-p", seatbeltProfile(policy), "--", ...argv], sandboxed: true },
		};
	}
	if (platform === "linux") {
		const failure = probe("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/true"]);
		if (failure) return NONE(`Bubblewrap (bwrap) cannot be used here: ${failure}. Install it to sandbox commands.`);
		return {
			// A protected folder that does not exist yet cannot be covered, hence "partial".
			support: { supported: true, mechanism: "bwrap", enforcement: "partial", networkIsolation: false },
			enforces: true,
			confine: (argv, policy) =>
				policy.mode === "full-access"
					? { argv: [...argv], sandboxed: false }
					: { argv: ["bwrap", ...bwrapArgs(policy), "--", ...argv], sandboxed: true },
		};
	}
	return NONE(`Commands are not sandboxed on ${platform} yet.`);
}

/** What a sandbox's own refusals look like in a command's output. Ordinary permission errors look the same. */
const DENIALS = /operation not permitted|read-only file system|permission denied/i;
/** The sandbox itself could not start the command. */
const RUNNER_FAILURES = /^(sandbox-exec: |bwrap: )/m;

/** Why a sandboxed command that failed may have failed, when its output points at the sandbox. */
export function sandboxVerdict(output: string, exitCode: number | null): "denied" | "runner" | undefined {
	if (exitCode === 0) return undefined;
	if (RUNNER_FAILURES.test(output)) return "runner";
	return DENIALS.test(output) ? "denied" : undefined;
}
