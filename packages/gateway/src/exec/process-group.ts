import { execFile, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

/** A PID alone is never proof of ownership after a gateway restart. Missing evidence means leave it alone. */
export function processIdentity(pid: number): string | undefined | Promise<string | undefined> {
	if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
	try {
		if (process.platform === "linux") {
			// comm may contain parentheses and spaces. The tail begins with state (field 3).
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
			if (Number(fields[2]) !== pid || !fields[19]) return;
			return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${fields[19]}`;
		}
		if (process.platform === "win32") {
			// Keep PowerShell startup off the gateway event loop.
			return promisify(execFile)(
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`,
				],
				{ timeout: 4000, windowsHide: true },
			).then(
				({ stdout }) => (/^\d+$/.test(stdout.trim()) ? stdout.trim() : undefined),
				() => undefined,
			);
		}
		const info = execFileSync("/bin/ps", ["-p", String(pid), "-o", "pgid=", "-o", "uid=", "-o", "lstart="], {
			env: { LC_ALL: "C" },
			encoding: "utf8",
			timeout: 1000,
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const [group, uid, ...start] = info.split(/\s+/);
		if (Number(group) === pid && uid && start.length) return [uid, ...start].join(" ");
	} catch {
		/* Already gone or inaccessible. */
	}
	return undefined;
}

export function signalGroup(pid: number, signal: "SIGTERM" | "SIGKILL") {
	if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
	try {
		if (process.platform === "win32") {
			spawn("taskkill", ["/pid", String(pid), "/T", ...(signal === "SIGKILL" ? ["/F"] : [])], {
				stdio: "ignore",
				windowsHide: true,
			}).on("error", () => {});
		} else process.kill(-pid, signal);
	} catch {
		/* Already gone. */
	}
}

export async function recoverGroup(pid: number, identity: string | undefined) {
	if (!identity || (await processIdentity(pid)) !== identity) return;
	signalGroup(pid, "SIGTERM");
	await new Promise((resolve) => setTimeout(resolve, 500));
	if ((await processIdentity(pid)) === identity) signalGroup(pid, "SIGKILL");
}
