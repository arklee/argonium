/** Local coding agents. Commands come from the gateway installation, never from a prompt or a project preset. */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { version as gatewayVersion } from "../package.json";
import type { AgentDefinition } from "./agents.ts";
import { signalGroup } from "./exec/process-group.ts";

export type ExternalTransport = "cli" | "acp";
export interface LocalAgent {
	name: string;
	displayName: string;
	program: string;
	args: string[];
	transport: ExternalTransport;
}

const candidates: [string, string, string, ExternalTransport, ...string[]][] = [
	["codex", "Codex", "codex-acp", "acp"],
	["codex", "Codex", "codex", "cli", "exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check"],
	["claude", "Claude Code", "claude-agent-acp", "acp"],
	[
		"claude",
		"Claude Code",
		"claude",
		"cli",
		"-p",
		"--verbose",
		"--output-format",
		"stream-json",
		"--permission-mode",
		"default",
	],
	["agy", "Antigravity", "agy", "acp", "acp", "--stdio"],
];

export function discoverLocalAgents(
	dirs = [
		...(process.env.PATH ?? "").split(delimiter),
		join(homedir(), ".local", "bin"),
		...(process.platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
	],
): LocalAgent[] {
	const agents: LocalAgent[] = [];
	// Prefer ACP across the whole search path, then respect PATH order within each candidate.
	for (const [name, displayName, binary, transport, ...args] of candidates) {
		if (agents.some((agent) => agent.name === name)) continue;
		for (const dir of dirs) {
			if (!isAbsolute(dir) || dir.split(/[\\/]/).includes("node_modules")) continue;
			const program = join(dir, process.platform === "win32" ? `${binary}.exe` : binary);
			try {
				accessSync(program, constants.X_OK);
				if (!statSync(program).isFile()) continue;
				agents.push({ name, displayName, program, transport, args });
				break;
			} catch {
				/* Try the next installation directory. */
			}
		}
	}
	return agents;
}

export function externalDefinition({ name, displayName, transport }: LocalAgent): AgentDefinition {
	return {
		name,
		displayName,
		transport,
		source: "builtin",
		readOnly: false,
		systemPrompt: "",
		description: `External ${displayName} (${transport.toUpperCase()}) on the gateway. Use when requested. Sends only the task and runs in this workspace. Full access skips gateway approval. No inherit_context, isolation, max_turns or mid-run steering.`,
	};
}

export interface ExternalRound {
	cwd: string;
	prompt: string;
	resume?: string;
	signal: AbortSignal;
	approve(details: Record<string, unknown>): Promise<boolean>;
	activity(text: string): void;
	track?(pid: number): () => void;
}
export interface ExternalResult {
	report: string;
	sessionId?: string;
	toolUses: number;
}

const MAX_REPORT = 128_000;
const clip = (text: string) => (text.length > MAX_REPORT ? `${text.slice(0, MAX_REPORT)}\n[truncated]` : text);

async function runAcp(proc: ChildProcessWithoutNullStreams, round: ExternalRound): Promise<ExternalResult> {
	let current: string | undefined;
	let report = "";
	let toolUses = 0;
	const app = acp
		.client()
		.onNotification("session/update", ({ params: { sessionId, update } }) => {
			// session/load replays old messages. Only the response to this prompt belongs in this round.
			if (sessionId !== current) return;
			if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
				if (report.length <= MAX_REPORT) report += update.content.text;
				round.activity(report.slice(-160));
			} else if (update.sessionUpdate === "tool_call") {
				toolUses++;
				round.activity(update.title);
			}
		})
		.onRequest("session/request_permission", async ({ params }) => {
			const cancelled = { outcome: { outcome: "cancelled" as const } };
			if (params.sessionId !== current || round.signal.aborted) return cancelled;
			const allow = params.options.find((option) => option.kind === "allow_once");
			const deny = params.options.find((option) => option.kind === "reject_once");
			const option = allow && (await round.approve({ tool: params.toolCall, option: allow.name })) ? allow : deny;
			if (!option || round.signal.aborted) return cancelled;
			return { outcome: { outcome: "selected", optionId: option.optionId } };
		});
	const stream = acp.ndJsonStream(
		Writable.toWeb(proc.stdin),
		Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>,
	);
	const connection = app.connect(stream);
	const { agent } = connection;
	const cancel = () => {
		if (current) void agent.notify("session/cancel", { sessionId: current }).catch(() => {});
	};
	round.signal.addEventListener("abort", cancel, { once: true });
	try {
		const hello = await agent.request("initialize", {
			protocolVersion: acp.PROTOCOL_VERSION,
			clientInfo: { name: "argonium", version: gatewayVersion },
			clientCapabilities: {},
		});
		if (hello.protocolVersion !== acp.PROTOCOL_VERSION) throw new Error("Incompatible ACP version.");
		const load = hello.agentCapabilities?.loadSession;
		const options = { cwd: round.cwd, mcpServers: [] };
		if (round.resume) {
			if (!load) throw new Error("This agent cannot load the previous ACP session.");
			await agent.request("session/load", { ...options, sessionId: round.resume });
			current = round.resume;
		} else {
			current = (await agent.request<acp.NewSessionResponse, acp.NewSessionRequest>("session/new", options)).sessionId;
		}
		round.signal.throwIfAborted();
		const result = await agent.request<acp.PromptResponse, acp.PromptRequest>("session/prompt", {
			sessionId: current,
			prompt: [{ type: "text", text: round.prompt }],
		});
		if (result.stopReason !== "end_turn") throw new Error(`ACP ended with ${result.stopReason}.`);
		return { report: clip(report), sessionId: load ? current : undefined, toolUses };
	} finally {
		round.signal.removeEventListener("abort", cancel);
		connection.close();
	}
}

interface CliState extends ExternalResult {
	error?: string;
	activity: ExternalRound["activity"];
}
interface CliAdapter {
	args(resume?: string): string[];
	event(state: CliState, event: Record<string, unknown>): void;
}

const object = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");

const cliAdapters: Record<string, CliAdapter> = {
	codex: {
		args: (resume) => (resume ? ["resume", resume, "-"] : ["-"]),
		event(state, event) {
			if (event.type === "thread.started" && text(event.thread_id)) state.sessionId = text(event.thread_id);
			const item = event.item;
			if (event.type === "item.started" && object(item)) {
				if (item.type === "agent_message") state.report = "";
				else if (item.type !== "reasoning") {
					state.toolUses++;
					state.activity(text(item.command) || text(item.type));
				}
			}
			if (event.type === "item.completed" && object(item) && item.type === "agent_message") {
				state.report = text(item.text);
				state.activity(state.report);
			}
			if (event.type === "turn.failed")
				state.error = (object(event.error) && text(event.error.message)) || "Codex turn failed.";
			if (event.type === "turn.completed") state.error = undefined;
			if (event.type === "error") state.error = text(event.message) || "Codex error.";
		},
	},
	claude: {
		args: (resume) => (resume ? ["--resume", resume] : []),
		event(state, event) {
			if (event.type === "assistant" && object(event.message) && Array.isArray(event.message.content)) {
				for (const block of event.message.content) {
					if (!object(block)) continue;
					if (block.type === "tool_use") {
						state.toolUses++;
						state.activity(text(block.name));
					}
					if (block.type === "text") state.activity(text(block.text));
				}
			}
			if (event.type === "result") {
				if (text(event.session_id)) state.sessionId = text(event.session_id);
				if (event.is_error || event.subtype !== "success")
					state.error = text(event.result) || text(event.subtype) || "Claude turn failed.";
				else state.report = text(event.result);
			}
		},
	},
};

async function runCli(
	proc: ChildProcessWithoutNullStreams,
	round: ExternalRound,
	adapter: CliAdapter,
): Promise<ExternalResult> {
	const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
	const exit = new Promise<number | null>((resolve) => proc.once("close", resolve));
	proc.stdin.end(round.prompt);
	const state: CliState = { report: "", sessionId: round.resume, toolUses: 0, activity: round.activity };
	for await (const line of lines) {
		// CLI banners and diagnostics are not model output.
		if (!line.trimStart().startsWith("{")) continue;
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (object(event)) adapter.event(state, event);
	}
	const code = await exit;
	if (state.error || code !== 0) throw new Error(state.error || `Agent exited with code ${code}.`);
	return { report: clip(state.report), sessionId: state.sessionId, toolUses: state.toolUses };
}

async function settlesWithin(pending: Promise<unknown>, ms: number) {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			pending.then(
				() => true,
				() => true,
			),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(() => resolve(false), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function shutdown(proc: ChildProcessWithoutNullStreams, closed: Promise<void>) {
	if (!proc.pid) return;
	// Give ACP a chance to flush session state on EOF, including after session/cancel.
	if (!proc.stdin.destroyed && !proc.stdin.writableEnded) proc.stdin.end();
	if (await settlesWithin(closed, 500)) return;
	if (proc.exitCode === null && proc.signalCode === null) signalGroup(proc.pid, "SIGTERM");
	if (await settlesWithin(closed, 1500)) return;
	if (proc.exitCode === null && proc.signalCode === null) signalGroup(proc.pid, "SIGKILL");
	if (!(await settlesWithin(closed, 500))) {
		proc.stdout.destroy();
		proc.stderr.destroy();
		proc.unref();
	}
}

/** A fresh process per round. Never interpolate text into a shell, auto-install packages, or retry a failed turn. */
export async function runExternal(agent: LocalAgent, round: ExternalRound): Promise<ExternalResult> {
	round.signal.throwIfAborted();
	const args = [...agent.args];
	const adapter = agent.transport === "cli" ? cliAdapters[agent.name] : undefined;
	if (agent.transport === "cli") {
		if (!adapter) throw new Error("Unknown CLI agent.");
		if (round.resume && !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(round.resume)) throw new Error("Invalid CLI session id.");
		args.push(...adapter.args(round.resume));
	}
	const env = { ...process.env };
	for (const key of Object.keys(env))
		if (key.startsWith("ARGONIUM_") || key === "CLAUDECODE" || key === "CODEX_THREAD_ID") delete env[key];
	const proc = spawn(agent.program, args, {
		cwd: round.cwd,
		env,
		detached: process.platform !== "win32",
		windowsHide: true,
	});
	// stderr can include credentials, diagnostics or arbitrary project content. Never put it in the parent prompt.
	proc.stderr.resume();
	const untrack = proc.pid ? round.track?.(proc.pid) : undefined;
	const closed = new Promise<void>((resolve) => proc.once("close", () => resolve()));
	let abort!: () => void;
	const stopped = new Promise<never>((_, reject) => {
		proc.once("error", reject);
		proc.stdin.on("error", reject);
		abort = () => reject(round.signal.reason);
		round.signal.addEventListener("abort", abort, { once: true });
	});
	const running = adapter ? runCli(proc, round, adapter) : runAcp(proc, round);
	try {
		const result = await Promise.race([running, stopped]);
		round.signal.throwIfAborted();
		if (!result.report.trim()) throw new Error("Agent ended without a report.");
		return result;
	} catch (error) {
		if (round.signal.aborted) throw round.signal.reason;
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`${agent.displayName}: ${message.slice(0, 1200)}`);
	} finally {
		round.signal.removeEventListener("abort", abort);
		// The SDK writes session/cancel asynchronously. Allow a reply before closing its transport.
		if (!adapter && round.signal.aborted) await settlesWithin(running, 500);
		await shutdown(proc, closed);
		untrack?.();
	}
}
