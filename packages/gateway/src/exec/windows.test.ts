import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { JobManager } from "./jobs.ts";
import { policyFor } from "./policy.ts";
import { openSandbox } from "./sandbox.ts";
import { commandEnvironment, mxcRequest, windowsCommand, windowsShell } from "./windows.ts";

const dir = mkdtempSync(join(tmpdir(), "argonium windows "));
const cwd = join(dir, "work");
const home = join(dir, "gateway");
mkdirSync(cwd);
mkdirSync(home);
mkdirSync(join(cwd, ".git", "hooks"), { recursive: true });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const shell = "C:\\Program Files\\Git\\bin\\bash.exe";
const command = windowsCommand(shell, 'printf "%s" "a b"');
const policy = (mode: "read-only" | "workspace-write") => policyFor({ mode, cwd, home });

test("Windows chooses Git Bash or inbox PowerShell without WSL or startup profiles", () => {
	expect(windowsShell(shell)).toBe(shell);
	expect(windowsShell(shell, "powershell", { SystemRoot: "C:\\Windows" })).toBe(
		"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
	);
	expect(windowsCommand(windowsShell(undefined, "auto", {}), "echo ok").slice(1)).toEqual([
		"-NoLogo",
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		"echo ok",
	]);
	expect(command.slice(1)).toEqual(["--noprofile", "--norc", "-c", 'printf "%s" "a b"']);
});

test("MXC uses exact argv and fresh offline read-only policy without inherited secrets", () => {
	const env = commandEnvironment({
		PATH: "C:\\Tools",
		ARGONIUM_TOKEN: "private",
		OPENAI_API_KEY: "private",
		BASH_ENV: "secret",
		MXC_CONFIG_BASE64: "spoof",
	});
	const request = mxcRequest(command, policy("read-only"), env);
	expect(request.containment).toBe("processcontainer");
	expect(request.process.commandLine).toBe(
		'"C:\\Program Files\\Git\\bin\\bash.exe" "--noprofile" "--norc" "-c" "printf \\"%s\\" \\"a b\\""',
	);
	expect(request.process.inheritDefaultEnv).toBe(false);
	expect(request.process.env).toEqual(["PATH=C:\\Tools"]);
	expect(request.filesystem.readwritePaths).toEqual([]);
	expect(request.filesystem.readonlyPaths).toContain(request.process.cwd);
	expect(request.filesystem.deniedPaths).toContain(policy("read-only").readDeny[0]);
	expect(request.network).toEqual({ egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } });
	expect(request.containerId).not.toBe(mxcRequest(command, policy("read-only"), env).containerId);
	expect(() => mxcRequest(["bash.exe"], policy("read-only"), env)).toThrow("absolute");
});

test("workspace commands retain protected directories", () => {
	const writable = policy("workspace-write");
	const request = mxcRequest(command, writable, {});
	expect(request.filesystem.readwritePaths).toContain(writable.cwd);
	expect(request.filesystem.readonlyPaths).toContain(writable.writeDeny[0]);
	expect(request.filesystem.deniedPaths).toContain(writable.readDeny[0]);
});

test("read-only jobs never launch on an unconfined host, even through a PTY", async () => {
	const jobs = new JobManager(home, openSandbox("off", "win32"));
	try {
		for (const tty of [true, false]) {
			const job = jobs.start({
				sessionId: "s",
				cwd,
				policy: policy("read-only"),
				tty,
				command: "echo x > escaped.txt",
			});
			expect(job.end?.kind).toBe("failed");
			expect(existsSync(join(cwd, "escaped.txt"))).toBe(false);
		}
	} finally {
		jobs.dispose();
	}
});

test("runner failure never retries on host", () => {
	const jobs = new JobManager(home, {
		support: { supported: true, mechanism: "mxc", readOnlyShell: true },
		enforces: true,
		confine() {
			throw new Error("launch failed");
		},
	});
	try {
		writeFileSync(join(cwd, "input"), "data");
		const job = jobs.start({ sessionId: "s", cwd, policy: policy("workspace-write"), command: "echo x > escaped.txt" });
		expect(job.end).toEqual({ kind: "failed", message: "launch failed" });
		expect(existsSync(join(cwd, "escaped.txt"))).toBe(false);
	} finally {
		jobs.dispose();
	}
});
