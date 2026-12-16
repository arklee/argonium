import { randomUUID } from "node:crypto";
import { accessSync, constants, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import type { GlobalEvent, MethodResult, TerminalEvent, TerminalInfo } from "@argonium/shared";
import type { IPty, spawn } from "@lydell/node-pty";
import { log } from "../config.ts";
import { RequestError } from "../server.ts";

export type TerminalSpawn = (
	shell: string,
	args: string[],
	options: Parameters<typeof spawn>[2],
) => Pick<IPty, "process" | "onData" | "onExit" | "write" | "resize" | "kill"> & {
	on?: (event: "error", listener: (error: unknown) => void) => unknown;
};
let loaded: { spawn: TerminalSpawn | undefined } | undefined;
/**
 * The PTY module is native and optional: it is required on first use, not at import, so a machine where it cannot
 * load still starts (without terminals). The outcome is cached, and a failure is logged once.
 */
export function loadTerminalSpawn(
	load: () => { spawn: TerminalSpawn } = () => createRequire(import.meta.url)("@lydell/node-pty"),
): TerminalSpawn | undefined {
	if (!loaded) {
		try {
			loaded = { spawn: load().spawn };
		} catch {
			log("Terminal support unavailable: could not load @lydell/node-pty native module");
			loaded = { spawn: undefined };
		}
	}
	return loaded.spawn;
}
const BUFFER_SIZE = 200_000;
interface Terminal {
	info: TerminalInfo;
	buffer: string;
	seq: number;
	pending: string;
	pty?: ReturnType<TerminalSpawn>;
	flushTimer?: ReturnType<typeof setTimeout>;
	saveTimer?: ReturnType<typeof setTimeout>;
	listeners: Set<(event: TerminalEvent) => void>;
	ended: boolean;
	ptyExited?: boolean;
	history?: Promise<void>;
}
function dimension(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) throw new RequestError("bad_request", "Terminal dimensions must be finite numbers");
	return Math.max(min, Math.min(max, Math.floor(value)));
}

export class TerminalManager {
	private readonly terminals = new Map<string, Terminal>();
	private readonly globalListeners = new Set<(event: GlobalEvent) => void>();
	private readonly directory: string;
	private readonly kills = new Set<Promise<void>>();
	private disposed = false;
	private readonly historyWrites = new Set<Promise<void>>();
	constructor(
		home: string,
		private readonly spawnPty?: TerminalSpawn,
		private readonly env = process.env,
		private readonly platform = process.platform,
	) {
		this.directory = join(home, "terminals");
		this.restore();
	}
	get available(): boolean {
		return Boolean(this.spawnPty);
	}
	requireAvailable(): void {
		if (!this.available)
			throw new RequestError("internal", "Terminal support unavailable: @lydell/node-pty could not be loaded");
		if (this.disposed) throw new RequestError("conflict", "Terminal manager is shutting down");
	}
	onGlobalEvent(listener: (event: GlobalEvent) => void): () => void {
		this.globalListeners.add(listener);
		return () => this.globalListeners.delete(listener);
	}
	private changed(cwd: string): void {
		for (const listener of this.globalListeners) {
			try {
				listener({ type: "terminals_changed", cwd });
			} catch {}
		}
	}
	list(cwd?: string): TerminalInfo[] {
		this.requireAvailable();
		return [...this.terminals.values()]
			.map((t) => ({ ...t.info }))
			.filter((t) => cwd === undefined || t.cwd === cwd)
			.sort((a, b) => a.createdAt - b.createdAt);
	}
	create(cwd: string, cols: number, rows: number, startDir?: string): TerminalInfo {
		this.requireAvailable();
		try {
			if (typeof cwd !== "string" || !statSync(cwd).isDirectory()) throw new Error();
		} catch {
			throw new RequestError("bad_request", "cwd must be an existing directory");
		}
		if (startDir !== undefined) {
			try {
				if (typeof startDir !== "string" || !isAbsolute(startDir) || !statSync(startDir).isDirectory())
					throw new Error();
			} catch {
				throw new RequestError("bad_request", "startDir must be an existing absolute directory");
			}
		}
		const shellCwd = startDir ?? cwd;
		cols = dimension(cols, 2, 1000);
		rows = dimension(rows, 1, 500);
		const owned = this.list(cwd);
		if (owned.length >= 20) {
			const oldest = owned.find((t) => t.restored);
			if (!oldest)
				throw new RequestError("conflict", "At most 20 terminals are allowed per cwd; close a terminal first");
			this.close(oldest.terminalId);
		}
		// The shell is started as a login shell, so it resolves its own environment; gateway settings are not passed on.
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(this.env)) {
			if (value !== undefined && !/^(ARGONIUM_|ELECTRON_)/i.test(key)) env[key] = value;
		}
		env.TERM = "xterm-256color";
		env.COLORTERM = "truecolor";
		const shells =
			this.platform === "win32"
				? ["powershell.exe", this.env.COMSPEC || "cmd.exe"]
				: [this.env.SHELL, "/bin/bash", "/bin/sh"];
		let pty: ReturnType<TerminalSpawn> | undefined;
		let shellName = "shell";
		for (const candidate of new Set(shells)) {
			if (!candidate) continue;
			let shell = candidate;
			// POSIX fork/exec errors can arrive after spawn returns, so check before spawning.
			if (this.platform !== "win32") {
				const paths = isAbsolute(shell)
					? [shell]
					: shell.includes("/")
						? [resolve(shellCwd, shell)]
						: (env.PATH ?? "/usr/bin:/bin").split(delimiter).map((dir) => resolve(shellCwd, dir, shell));
				const executable = paths.find((path) => {
					try {
						accessSync(path, constants.X_OK);
						return statSync(path).isFile();
					} catch {
						return false;
					}
				});
				if (!executable) continue;
				shell = executable;
			}
			try {
				pty = this.spawnPty!(shell, this.platform === "win32" ? [] : ["-l"], {
					cwd: shellCwd,
					cols,
					rows,
					env,
					name: "xterm-256color",
				});
				shellName = basename(shell);
				break;
			} catch {}
		}
		if (!pty) throw new RequestError("internal", "Could not start the terminal login shell");
		const info: TerminalInfo = {
			terminalId: randomUUID(),
			cwd,
			title: shellName,
			status: "running",
			cols,
			rows,
			createdAt: Date.now(),
		};
		try {
			info.title = (pty.process && basename(pty.process)) || shellName;
		} catch {}
		const t: Terminal = { info, pty, buffer: "", seq: 0, pending: "", listeners: new Set(), ended: false };
		this.terminals.set(info.terminalId, t);
		pty.on?.("error", (error) => {
			// node-pty's POSIX socket also reports normal EOF as EIO and transient reads as
			// EAGAIN. Its own listener ignores these, but ours still receives them.
			// Leave completion to onExit so the real exit code is preserved.
			const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
			if (this.platform !== "win32" && (code === "EIO" || code === "EAGAIN")) return;
			log("Terminal PTY error");
			void this.kill(t);
			this.finish(t);
		});
		pty.onData((data) => {
			if (t.ended || !this.terminals.has(info.terminalId)) return;
			t.seq += data.length;
			t.buffer = (t.buffer + data).slice(-BUFFER_SIZE);
			t.pending += data;
			if (Buffer.byteLength(t.pending, "utf8") >= 64 * 1024) this.flush(t);
			else t.flushTimer ??= setTimeout(() => this.flush(t), 16);
			t.saveTimer ??= setTimeout(() => {
				t.saveTimer = undefined;
				this.save(t);
			}, 2000);
		});
		pty.onExit(({ exitCode, signal }) => {
			t.ptyExited = true;
			this.finish(t, exitCode, signal);
		});
		this.save(t);
		this.changed(cwd);
		return { ...info };
	}
	private require(id: string): Terminal {
		this.requireAvailable();
		const t = this.terminals.get(id);
		if (!t) throw new RequestError("not_found", "Unknown terminal");
		return t;
	}
	subscribe(id: string, listener: (event: TerminalEvent) => void): () => void {
		const t = this.require(id);
		t.listeners.add(listener);
		return () => t.listeners.delete(listener);
	}
	attach(id: string, sinceSeq?: number): MethodResult<"terminal.attach"> {
		const t = this.require(id);
		this.flush(t);
		const start = t.seq - t.buffer.length;
		const reset = sinceSeq === undefined || !Number.isInteger(sinceSeq) || sinceSeq < start || sinceSeq > t.seq;
		return { info: { ...t.info }, data: reset ? t.buffer : t.buffer.slice(sinceSeq! - start), seq: t.seq, reset };
	}
	write(id: string, data: string): void {
		const t = this.require(id);
		if (t.info.status === "exited") throw new RequestError("conflict", "Terminal has exited");
		if (typeof data !== "string") throw new RequestError("bad_request", "Terminal input must be a string");
		try {
			t.pty!.write(data);
		} catch {
			throw new RequestError("conflict", "Could not write to terminal");
		}
	}
	resize(id: string, cols: number, rows: number): void {
		const t = this.require(id);
		cols = dimension(cols, 2, 1000);
		rows = dimension(rows, 1, 500);
		try {
			if (t.info.status === "running") t.pty?.resize(cols, rows);
		} catch {
			throw new RequestError("conflict", "Could not resize terminal");
		}
		t.info.cols = cols;
		t.info.rows = rows;
		t.saveTimer ??= setTimeout(() => {
			t.saveTimer = undefined;
			this.save(t);
		}, 2000);
	}
	close(id: string): void {
		this.requireAvailable();
		const t = this.terminals.get(id);
		if (!t) return;
		this.terminals.delete(id);
		clearTimeout(t.flushTimer);
		clearTimeout(t.saveTimer);
		t.listeners.clear();
		void this.kill(t);
		this.queueHistory(t, async () => {
			await rm(this.path(id), { force: true });
		});
		this.changed(t.info.cwd);
	}
	rename(id: string, title: string): TerminalInfo {
		this.requireAvailable();
		const t = this.terminals.get(id);
		if (!t) throw new RequestError("not_found", `Unknown terminal ${id}`);
		const trimmed = title.trim().slice(0, 80);
		if (trimmed !== t.info.title) {
			t.info.title = trimmed;
			t.saveTimer ??= setTimeout(() => {
				t.saveTimer = undefined;
				this.save(t);
			}, 2000);
			this.changed(t.info.cwd);
		}
		return { ...t.info };
	}
	private emit(t: Terminal, event: TerminalEvent): void {
		for (const listener of t.listeners) {
			try {
				listener(event);
			} catch {}
		}
	}
	private flush(t: Terminal): void {
		clearTimeout(t.flushTimer);
		t.flushTimer = undefined;
		if (!t.pending) return;
		const data = t.pending;
		t.pending = "";
		this.emit(t, { type: "output", terminalId: t.info.terminalId, seq: t.seq, data });
	}
	private finish(t: Terminal, exitCode?: number, signal?: number): void {
		if (t.ended) return;
		t.ended = true;
		this.flush(t);
		t.info.status = "exited";
		t.info.exitCode = exitCode;
		clearTimeout(t.saveTimer);
		t.saveTimer = undefined;
		if (!this.terminals.has(t.info.terminalId)) return;
		this.emit(t, { type: "exit", terminalId: t.info.terminalId, exitCode, signal });
		this.save(t);
		this.changed(t.info.cwd);
	}
	private kill(t: Terminal): Promise<void> {
		if (!t.pty || t.info.status !== "running") return Promise.resolve();
		try {
			t.pty.kill(this.platform === "win32" ? undefined : "SIGHUP");
		} catch {}
		if (this.platform === "win32") return Promise.resolve();
		const pending = new Promise<void>((resolve) => {
			setTimeout(() => {
				if (!t.ptyExited) {
					try {
						t.pty?.kill("SIGKILL");
					} catch {}
				}
				resolve();
			}, 2000);
		});
		this.kills.add(pending);
		void pending.then(() => this.kills.delete(pending));
		return pending;
	}
	private path(id: string): string {
		return join(this.directory, `${id}.json`);
	}
	private queueHistory(t: Terminal, operation: () => Promise<void>): void {
		const pending = (t.history ?? Promise.resolve()).then(operation).catch(() => {
			log("Could not update terminal history");
		});
		t.history = pending;
		this.historyWrites.add(pending);
		void pending.then(() => this.historyWrites.delete(pending));
	}
	private save(t: Terminal): void {
		this.queueHistory(t, async () => {
			if (!this.terminals.has(t.info.terminalId)) return;
			const path = this.path(t.info.terminalId);
			const tmp = `${path}.tmp`;
			const data = JSON.stringify({ info: t.info, buffer: t.buffer, seq: t.seq });
			try {
				await mkdir(this.directory, { recursive: true, mode: 0o700 });
				await chmod(this.directory, 0o700);
				await writeFile(tmp, data, { mode: 0o600 });
				await chmod(tmp, 0o600);
				await rename(tmp, path);
			} finally {
				await rm(tmp, { force: true });
			}
		});
	}
	private restore(): void {
		let files: string[];
		try {
			files = readdirSync(this.directory);
		} catch {
			return;
		}
		for (const file of files) {
			if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
			try {
				const { info, buffer, seq } = JSON.parse(readFileSync(join(this.directory, file), "utf8"));
				if (
					!info ||
					`${info.terminalId}.json` !== file ||
					typeof info.cwd !== "string" ||
					typeof info.title !== "string" ||
					!Number.isFinite(info.createdAt) ||
					!Number.isInteger(seq) ||
					typeof buffer !== "string" ||
					seq < buffer.length
				)
					continue;
				const restored: TerminalInfo = {
					terminalId: info.terminalId,
					cwd: info.cwd,
					title: info.title,
					createdAt: info.createdAt,
					cols: dimension(info.cols, 2, 1000),
					rows: dimension(info.rows, 1, 500),
					status: "exited",
					restored: true,
					exitCode: typeof info.exitCode === "number" ? info.exitCode : undefined,
				};
				this.terminals.set(info.terminalId, {
					info: restored,
					buffer: buffer.slice(-BUFFER_SIZE),
					seq,
					pending: "",
					listeners: new Set(),
					ended: true,
				});
			} catch {
				log("Ignoring invalid terminal history");
			}
		}
		const counts = new Map<string, number>();
		for (const t of [...this.terminals.values()].sort((a, b) => b.info.createdAt - a.info.createdAt)) {
			const count = (counts.get(t.info.cwd) ?? 0) + 1;
			counts.set(t.info.cwd, count);
			if (count > 20) {
				this.terminals.delete(t.info.terminalId);
				try {
					rmSync(this.path(t.info.terminalId), { force: true });
				} catch {}
			}
		}
	}
	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		for (const t of this.terminals.values()) {
			this.flush(t);
			clearTimeout(t.saveTimer);
			void this.kill(t);
			this.save(t);
		}
		await Promise.all(this.kills);
		for (const t of this.terminals.values()) {
			this.finish(t);
			this.save(t);
			t.listeners.clear();
		}
		await Promise.all(this.historyWrites);
		this.globalListeners.clear();
	}
}
