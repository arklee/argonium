// Run under Bun against the real terminal driver, independently of the model and the UI.
import assert from "node:assert/strict";
import { constants } from "node:os";
import { loadTerminalSpawn } from "../src/exec/pty.ts";

assert(process.versions.bun, "Run this probe with Bun");
const spawn = loadTerminalSpawn();
assert(spawn);
const windows = process.platform === "win32";
const options = { name: "xterm-256color", cwd: process.cwd(), env: process.env, cols: 80, rows: 24 };
async function probe(script: string, interact?: (pty: ReturnType<NonNullable<typeof spawn>>, text: string) => void) {
	const pty = spawn!(
		windows ? "cmd.exe" : "/bin/sh",
		windows ? ["/d", "/v:on", "/c", script] : ["-c", script],
		options,
	);
	let text = "";
	let sent = false;
	return new Promise<{ text: string; exitCode: number; signal?: number }>((resolve, reject) => {
		const timeout = setTimeout(() => {
			pty.kill(windows ? undefined : "SIGKILL");
			reject(new Error(`PTY timeout: ${text.slice(-150)}`));
		}, 5000);
		pty.onData((data) => {
			text += data;
			if (!sent && text.includes("READY")) {
				sent = true;
				interact?.(pty, text);
			}
		});
		pty.onExit((event) => {
			clearTimeout(timeout);
			resolve({ text, ...event });
		});
	});
}
const interactive = await probe(
	windows
		? "echo READY & set /p answer= & echo accepted-!answer! & exit /b 7"
		: "echo READY; read answer; stty size; echo accepted-$answer; exit 7",
	(pty) => {
		pty.resize(96, 35);
		pty.write("hello\r");
	},
);
assert.equal(interactive.exitCode, 7);
assert.match(interactive.text, /accepted-hello/);
if (!windows) {
	assert.match(interactive.text, /35 96/);
	const utf = await probe(
		String.raw`printf '\344'; sleep 0.05; printf '\270\255'; head -c 65536 /dev/zero | tr '\000' x; printf END`,
	);
	assert.equal(utf.text, `中${"x".repeat(65536)}END`);
	const interrupted = await probe("echo READY; exec sleep 20", (pty) => pty.write("\x03"));
	assert.equal(interrupted.signal, constants.signals.SIGINT);
}
console.log("Bun PTY passed", process.platform);
