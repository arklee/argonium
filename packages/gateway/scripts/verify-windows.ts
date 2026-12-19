// Bundle this client with esbuild for Windows smoke tests. Run next to gateway.mjs and wxc-exec.exe.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type SandboxSupport, WebSocketAgentClient } from "@argonium/shared";

assert.equal(process.platform, "win32");
const root = mkdtempSync(join(tmpdir(), "argonium sandbox test "));
const cwd = join(root, "project");
mkdirSync(cwd);
writeFileSync(join(cwd, "source.txt"), "read-ok");
const token = randomUUID();
const port = 30000 + Math.floor(Math.random() * 20000);
const gateway = spawn(process.execPath, [join(import.meta.dirname, "gateway.mjs"), "serve"], {
	cwd,
	env: {
		SystemRoot: process.env.SystemRoot,
		PATH: process.env.PATH,
		USERPROFILE: process.env.USERPROFILE,
		TEMP: process.env.TEMP,
		TMP: process.env.TMP,
		ProgramFiles: process.env.ProgramFiles,
		ARGONIUM_HOME: join(root, "home"),
		ARGONIUM_TOKEN: token,
		ARGONIUM_PORT: String(port),
		ARGONIUM_CWD: cwd,
		ARGONIUM_DESKTOP_STDIN: "1",
		ARGONIUM_FAUX: "1",
		ARGONIUM_FAUX_TPS: "300",
		ARGONIUM_EXTERNAL_AGENTS: "off",
	},
});
const client = new WebSocketAgentClient({ url: `ws://127.0.0.1:${port}`, token, clientName: "windows-sandbox-check" });
try {
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("Gateway start timed out")), 25000);
		gateway.stderr.on("data", (chunk) => {
			if (String(chunk).includes("gateway listening")) {
				clearTimeout(timer);
				resolve();
			}
		});
	});
	const support = new Promise<SandboxSupport>((resolve) =>
		client.onConnectionChange((connection) => {
			if (connection.status === "connected") resolve(connection.environment.sandbox);
		}),
	);
	const {
		state: { sessionId },
	} = await client.request("sessions.create", { cwd });
	const sandbox = await support;
	console.log(process.arch, sandbox);
	if (sandbox.supported) assert.equal(sandbox.mechanism, "mxc");
	else assert.match(sandbox.reason ?? "", /PSEC|requires Windows ProcessContainer/);
	const bash = process.argv[2];
	if (bash) await client.request("settings.update", { pi: { shellPath: bash } });
	const prompt = (text: string) =>
		client.request("sessions.prompt", { sessionId, text, clientMessageId: randomUUID() });
	const wait = async (pending = false) => {
		for (let i = 0; i < 180; i++) {
			await delay(100);
			const response = await client.request("sessions.attach", { sessionId });
			if (!("snapshot" in response)) continue;
			const state = response.snapshot.state;
			if (state.pendingInteractions.length) {
				assert(pending, "Unexpected approval");
				return state;
			}
			if (!pending && state.status === "idle" && state.items.at(-1)?.kind === "assistant") return state;
		}
		throw new Error(`Timed out waiting for ${pending ? "approval" : "answer"}`);
	};
	const mode = (mode: "workspace-write" | "read-only") =>
		client.request("sessions.setPermissionMode", { sessionId, mode });
	const marker = join(cwd, "marker.txt");
	await mode("read-only");
	await prompt("!cat source.txt");
	const read = Object.values((await wait()).tools).at(-1);
	if (sandbox.supported) assert.match(read?.output ?? "", /read-ok/);
	else {
		assert.equal(read?.status, "error");
		await prompt('!!grep {"query":"read-ok"}');
		assert.match(Object.values((await wait()).tools).at(-1)?.output ?? "", /source.txt:1: read-ok/);
	}
	await prompt("!echo no > marker.txt");
	await wait();
	await prompt('!!write {"path":"marker.txt","content":"no"}');
	await wait();
	assert(!existsSync(marker));
	await mode("workspace-write");
	await prompt("!echo allowed > marker.txt");
	if (!sandbox.supported) {
		const item = (await wait(true)).pendingInteractions[0]!;
		assert(item.kind === "tool_approval" && item.unsandboxed && !item.suggestedRule);
		assert(!existsSync(marker));
		await client.request("interactions.respond", {
			sessionId,
			interactionId: item.id,
			response: { decision: "allow" },
		});
	}
	await wait();
	assert.match(readFileSync(marker, "utf8").replaceAll("\0", ""), /allowed/);
	if (!sandbox.supported) {
		await prompt("!echo allowed > again.txt");
		await wait(true);
		await mode("read-only");
		await wait();
		assert(!existsSync(join(cwd, "again.txt")));
	} else {
		await prompt("!echo no > ../outside.txt");
		await wait();
		assert(!existsSync(join(root, "outside.txt")));
	}
	console.log("PASS Windows gateway", bash ? "custom shell" : "default shell");
} finally {
	client.close();
	const closed = once(gateway, "exit");
	gateway.stdin.end();
	const timer = setTimeout(() => gateway.kill(), 5000);
	if (gateway.exitCode === null) await closed;
	clearTimeout(timer);
	rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
