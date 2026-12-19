/** Microsoft Execution Containers, one ProcessContainer per job. The same executor accepts pipes and ConPTY. */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import type { WindowsShellSetting } from "@argonium/shared";
import { nativeRoot } from "../config.ts";
import { type ExecPolicy, policyFor } from "./policy.ts";
import type { Sandbox } from "./sandbox.ts";

// The exact standalone executors from @microsoft/mxc-sdk 1.3.0. Never search PATH or the project for this binary.
const hashes: Record<string, string> = {
	arm64: "328cc9bc9513a4091b0c35c630f698dd021804693589179646d6fe8d5730c912",
	x64: "99d697f3a29b16432ed6e53b339302acb554cf7750526a9815416e4311bc1bb5",
};

const powerShell = (env: NodeJS.ProcessEnv) =>
	win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export const isPowerShell = (shell: string) => /^(powershell|pwsh)(\.exe)?$/i.test(win32.basename(shell));

export function windowsShell(configured?: string, choice: WindowsShellSetting = "auto", env = process.env) {
	if (choice === "powershell") return powerShell(env);
	if (configured) return configured;
	for (const root of [
		env.ProgramW6432,
		env.ProgramFiles,
		env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs"),
	]) {
		if (!root) continue;
		const bash = win32.join(root, "Git", "bin", "bash.exe");
		if (existsSync(bash)) return bash;
	}
	if (choice === "bash") return win32.join(env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
	return powerShell(env);
}

export function windowsCommand(shell: string, command: string) {
	return isPowerShell(shell)
		? [shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]
		: [shell, "--noprofile", "--norc", "-c", command];
}

// CommandLineToArgvW quoting including backslashes immediately before a quote or the end.
function quote(arg: string) {
	return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&")}"`;
}

export function mxcRequest(argv: readonly string[], policy: ExecPolicy, env: NodeJS.ProcessEnv) {
	const shell = argv[0];
	if (!shell || !win32.isAbsolute(shell)) throw new Error("MXC requires an absolute Windows shell path.");
	const bin = win32.dirname(shell);
	const tools =
		/^(ba)?sh\.exe$/i.test(win32.basename(shell)) && win32.basename(bin).toLowerCase() === "bin"
			? win32.dirname(bin)
			: bin;
	const readonlyPaths = new Set([tools]);
	for (const path of [env.SystemRoot, env.ProgramFiles, env["ProgramFiles(x86)"], ...(env.PATH ?? "").split(";")]) {
		if (path && win32.isAbsolute(path) && win32.parse(path).root !== path && existsSync(path)) readonlyPaths.add(path);
	}
	const readOnly = policy.mode === "read-only";
	if (readOnly) readonlyPaths.add(policy.cwd);
	const writable = readOnly ? [] : policy.writableRoots.filter(existsSync);
	// A more specific grant takes precedence in MXC. Do not re-open a protected subtree via PATH.
	const blocked = policy.readDeny.map((p) => win32.normalize(p).toLowerCase());
	const outside = (p: string) =>
		!blocked.some((root) => {
			const rel = win32.relative(root, p);
			return !rel || (!win32.isAbsolute(rel) && rel !== ".." && !rel.startsWith("..\\"));
		});
	return {
		version: "1.0.0",
		containment: "processcontainer",
		containerId: randomBytes(16).toString("hex"),
		lifecycle: { destroyOnExit: true, preservePolicy: false },
		process: {
			commandLine: argv.map(quote).join(" "),
			cwd: policy.cwd,
			timeout: 0,
			inheritDefaultEnv: false,
			env: Object.entries(env)
				.filter(([, v]) => v !== undefined)
				.map(([k, v]) => `${k}=${v}`),
		},
		filesystem: {
			readonlyPaths: [...readonlyPaths]
				.filter(outside)
				.filter((p) => !writable.includes(p))
				.concat(policy.writeDeny.filter(existsSync)),
			readwritePaths: writable.filter(outside),
			deniedPaths: policy.readDeny.filter(existsSync),
		},
		network: {
			egress: { default: policy.network === "deny" ? "deny" : "allow" },
			ingress: { default: "deny", hostLoopback: "deny" },
		},
		ui: { disable: false, clipboard: "none", injection: false },
		processContainer: { leastPrivilege: false, capabilities: [] },
	};
}

function launch(exe: string, argv: readonly string[], policy: ExecPolicy, env: NodeJS.ProcessEnv) {
	const encoded = Buffer.from(JSON.stringify(mxcRequest(argv, policy, env))).toString("base64");
	if (encoded.length > 32760) throw new Error("MXC request exceeds Windows environment variable size.");
	return { argv: [exe, "--config-env"], sandboxed: true, env: { ...env, MXC_CONFIG_BASE64: encoded } };
}

export function windowsSandbox(): Sandbox {
	const exe = nativeRoot
		? win32.join(nativeRoot, "gateway/wxc-exec.exe")
		: fileURLToPath(
				new URL(import.meta.url.endsWith(".ts") ? "../../dist/wxc-exec.exe" : "./wxc-exec.exe", import.meta.url),
			);
	if (!existsSync(exe)) throw new Error("Missing MXC executor. For source builds run bun scripts/windows-sandbox.mjs.");
	if (createHash("sha256").update(readFileSync(exe)).digest("hex") !== hashes[process.arch])
		throw new Error("MXC executor checksum or architecture mismatch.");
	const options = { windowsHide: true, timeout: 8000, encoding: "utf8" as const };
	const probe = spawnSync(exe, ["--probe"], options);
	if (probe.status !== 0) throw new Error(probe.error?.message ?? "MXC probe failed.");
	const result = JSON.parse(probe.stdout);
	if (result.tier !== "base-container" || result.probes?.baseContainerSupportsDenyPaths !== true)
		throw new Error(result.error || "MXC requires Windows ProcessContainer with denied-path support.");
	// A supported API alone is insufficient. Test the executor, pipe forwarding and actual write restriction.
	const cwd = realpathSync(mkdtempSync(win32.join(tmpdir(), "argonium-mxc-")));
	try {
		writeFileSync(win32.join(cwd, "input.txt"), "ARGONIUM_MXC_READY");
		const policy = policyFor({ mode: "read-only", cwd, home: win32.join(cwd, "private") });
		const probeScript =
			"Get-Content -LiteralPath input.txt; try { Set-Content -LiteralPath forbidden.txt -Value x -ErrorAction Stop } catch { if ($_.CategoryInfo.Category -eq 'PermissionDenied') { Write-Output 'WRITE_DENIED' } }";
		const confined = launch(exe, windowsCommand(powerShell(process.env), probeScript), policy, commandEnvironment());
		const test = spawnSync(exe, confined.argv.slice(1), { ...options, cwd, env: confined.env });
		if (
			test.status !== 0 ||
			!test.stdout?.includes("ARGONIUM_MXC_READY") ||
			!test.stdout.includes("WRITE_DENIED") ||
			existsSync(win32.join(cwd, "forbidden.txt"))
		)
			throw new Error("MXC read-only self-test failed.");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
	return {
		enforces: true,
		support: { supported: true, mechanism: "mxc", enforcement: "full", networkIsolation: false, readOnlyShell: true },
		confine: (argv, policy, env) =>
			policy.mode === "full-access"
				? { argv: [...argv], sandboxed: false }
				: launch(exe, argv, policy, env ?? commandEnvironment()),
	};
}

/** Keep credentials, startup hooks and gateway configuration out of the command environment. */
export function commandEnvironment(source = process.env) {
	const env: NodeJS.ProcessEnv = {};
	for (const key of [
		"PATH",
		"SystemRoot",
		"WINDIR",
		"COMSPEC",
		"PATHEXT",
		"ProgramFiles",
		"ProgramFiles(x86)",
		"ProgramW6432",
		"ProgramData",
		"USERPROFILE",
		"APPDATA",
		"LOCALAPPDATA",
		"HOME",
		"HOMEDRIVE",
		"HOMEPATH",
		"USERNAME",
		"TEMP",
		"TMP",
		"TMPDIR",
		"LANG",
		"LC_ALL",
		"SHELL",
		"TERM",
	]) {
		if (source[key]) env[key] = source[key];
	}
	return env;
}
