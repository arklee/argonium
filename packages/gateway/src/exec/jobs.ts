/**
 * Every process the model starts is a job, born here and nowhere else. A job belongs to its session: not to the tool
 * call, turn or script that started it, so waiting for one can end without ending the process.
 *
 * A job ends in one of the ways `JobEnd` names. Nothing is left running that this file does not know about: on
 * shutdown every job is stopped, and after a crash `reconcile` stops what the dead gateway left behind.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters, TextDecoder } from "node:util";
import type { ExecPolicy } from "./policy.ts";
import { processIdentity, recoverGroup, signalGroup } from "./process-group.ts";
import { loadTerminalSpawn, type TerminalSpawn } from "./pty.ts";
import type { Sandbox } from "./sandbox.ts";
import { commandEnvironment, windowsCommand, windowsShell } from "./windows.ts";

/** Kept in memory per job; the whole output is in the job's log file. */
const RING_BYTES = 256 * 1024;
const MAX_RUNNING_PER_SESSION = 16;
/** Finished jobs kept per session, so their output can still be read. */
const MAX_FINISHED_PER_SESSION = 32;

/** No prompt can be answered: programs that would open an editor or a pager, or ask for a password, say so instead. */
const NON_INTERACTIVE_ENV = {
	TERM: "dumb",
	PAGER: "cat",
	GIT_PAGER: "cat",
	GIT_TERMINAL_PROMPT: "0",
	GIT_EDITOR: "true",
	EDITOR: "true",
	NO_COLOR: "1",
	CI: "1",
};

export type JobEnd =
	| { kind: "exited"; exitCode: number | null; signal?: string }
	| { kind: "killed"; by: "model" | "user" | "abort" | "session" | "shutdown" }
	| { kind: "failed"; message: string };

/** Only notify may start another reply. Steer feeds an existing reply, collect waits for job_output. */
export type Completion = "collect" | "steer" | "notify";

export interface JobInfo {
	id: string;
	sessionId: string;
	command: string;
	cwd: string;
	startedAt: number;
	endedAt?: number;
	end?: JobEnd;
	/** Suppress short foreground commands in the task dock. Once visible, keep their final state. */
	visible?: boolean;
	/** Detached from the original call, regardless of who will collect the result. */
	background: boolean;
	completion?: Completion;
	/** First input stays stable across every generation and tool round of one reply. */
	submission?: number;
	/** A command launched in a metered turn must not start an ordinary reply later. */
	passive?: boolean;
	/** Terminal status still available for collection, even for a command with no output. */
	uncollected?: boolean;
	/** A completion notice was delivered (or is in flight) for this job. */
	notified?: boolean;
	/** The file every byte of output goes to. */
	logPath: string;
	/** Bytes of output so far. */
	bytes: number;
	/** The operating system holds it to the policy it was started under. */
	permissionMode?: ExecPolicy["mode"];
	sandboxed: boolean;
	/** The tool call that started it, for clients to show it there. */
	callId?: string;
	tty?: boolean;
	owner?: string;
	/** Parent session branch at launch. A child process can have a different PTY owner. */
	branch?: string | number;
	displayCommand?: string;
}

interface Job extends Omit<JobInfo, "background" | "uncollected"> {
	pty?: ReturnType<TerminalSpawn>;
	detachRequested?: boolean;
	outputWaiters?: number;
	collected?: boolean;
	/** Only short inline reads are held, and never longer than the job itself. */
	notice?: { sent: Promise<boolean>; read?: JobRead };
	identity?: string;
	pid?: number;
	reveal?: ReturnType<typeof setTimeout>;
	ring: Buffer;
	/** Bytes dropped from the front of `ring`. */
	dropped: number;
	/** Where the model's reading stands, in bytes of the whole output. */
	cursor: number;
	/** One model reader across foreground streaming, job_output and the end notice. */
	decoder: TextDecoder;
	pendingTitle?: string;
	waiters: Set<() => void>;
	/** A reader that takes output as it comes; the reading mark moves with it. */
	follower?: (text: string) => void;
	killedBy?: Extract<JobEnd, { kind: "killed" }>["by"];
}

export interface JobRead {
	text: string;
	/** Output the reader missed because it was dropped from memory; it is all in `logPath`. */
	skippedBytes: number;
}

interface Persisted {
	identity?: string;
	external?: boolean;
	id: string;
	sessionId: string;
	branch?: string | number;
	pid: number;
	command: string;
	startedAt: number;
}

export class JobManager {
	private readonly jobs = new Map<string, Job>();
	private readonly external = new Map<number, Persisted>();
	private readonly dir: string;
	private readonly indexFile: string;
	private readonly endListeners = new Set<(job: JobInfo) => void>();
	private readonly changeListeners = new Set<(sessionId: string) => void>();

	constructor(
		home: string,
		private readonly sandbox?: Sandbox,
	) {
		this.dir = join(home, "jobs");
		this.indexFile = join(this.dir, "running.json");
		mkdirSync(this.dir, { recursive: true });
	}

	/**
	 * After a start: stop the process groups a gateway that died left behind, and say which sessions lost a job. Their
	 * handles are gone with the old process, so they cannot be taken over, only ended.
	 */
	async reconcile(): Promise<Persisted[]> {
		if (!existsSync(this.indexFile)) return [];
		let left: Persisted[] = [];
		try {
			const entries = JSON.parse(readFileSync(this.indexFile, "utf8"));
			if (Array.isArray(entries))
				left = entries.filter((item) => item && typeof item.command === "string" && typeof item.sessionId === "string");
		} catch {
			left = [];
		}
		await Promise.all(left.map((job) => recoverGroup(job.pid, job.identity)));
		rmSync(this.indexFile, { force: true });
		// Subagents deliver their own interruption notice.
		return left.filter((job) => !job.external);
	}

	start(options: {
		sessionId: string;
		command: string;
		cwd: string;
		policy: ExecPolicy;
		shellPath?: string;
		env?: Record<string, string>;
		callId?: string;
		tty?: boolean;
		owner?: string;
		branch?: string | number;
		displayCommand?: string;
	}): JobInfo {
		const running = this.list(options.sessionId).filter((job) => !job.end).length;
		if (running >= MAX_RUNNING_PER_SESSION)
			throw new Error(
				`${running} jobs are already running in this session. Stop one with job_kill before starting another.`,
			);
		let id: string;
		do id = randomBytes(3).toString("hex");
		while (this.jobs.has(id) || existsSync(join(this.dir, `${id}.log`)));
		const job: Job = {
			id,
			sessionId: options.sessionId,
			command: options.command,
			tty: options.tty === true,
			owner: options.owner,
			branch: options.branch,
			displayCommand: options.displayCommand,
			cwd: options.cwd,
			startedAt: Date.now(),
			logPath: join(this.dir, `${id}.log`),
			bytes: 0,
			permissionMode: options.policy.mode,
			sandboxed: false,
			...(options.callId ? { callId: options.callId } : {}),
			ring: Buffer.alloc(0),
			dropped: 0,
			cursor: 0,
			decoder: new TextDecoder("utf-8", { ignoreBOM: true }),
			waiters: new Set(),
		};
		writeFileSync(job.logPath, "");
		this.jobs.set(id, job);
		try {
			// The policy is fixed here: a mode changed later does not reach a process that is already running.
			const shell =
				process.platform === "win32"
					? windowsCommand(windowsShell(options.shellPath), options.command)
					: [options.shellPath || "/bin/bash", "-c", options.command];
			const readOnly = options.policy.mode === "read-only";
			const clean = readOnly || (process.platform === "win32" && options.policy.mode !== "full-access");
			const baseEnv = {
				...(clean ? commandEnvironment() : process.env),
				...(options.tty ? { TERM: "xterm-256color" } : NON_INTERACTIVE_ENV),
				...options.env,
			};
			const confined = this.sandbox?.confine(shell, options.policy, baseEnv) ?? { argv: shell, sandboxed: false };
			if (readOnly && (!confined.sandboxed || !this.sandbox?.support.readOnlyShell))
				throw new Error("Read-only commands require an OS sandbox with network isolation.");
			const env = confined.env ?? baseEnv;
			job.sandboxed = confined.sandboxed;
			const [program, ...args] = confined.argv;
			// Its own process group, so the whole tree can be stopped at once.
			const onExit = (exitCode: number | null, signal?: string | null) =>
				this.finish(
					job,
					job.killedBy
						? { kind: "killed", by: job.killedBy }
						: { kind: "exited", exitCode, ...(signal ? { signal } : {}) },
				);
			if (job.tty) {
				const startPty = loadTerminalSpawn();
				if (!startPty) throw new Error("PTY unavailable. Retry without tty for a non-interactive command.");
				const pty = startPty(program!, args, {
					cwd: options.cwd,
					env,
					cols: 100,
					rows: 30,
					name: "xterm-256color",
				});
				job.pty = pty;
				job.pid = pty.pid;
				pty.onData((text) => this.output(job, Buffer.from(text)));
				pty.onExit(({ exitCode, signal }) => onExit(signal ? null : exitCode, signal ? String(signal) : undefined));
				pty.on?.("error", (error) => {
					const code = (error as NodeJS.ErrnoException)?.code;
					if (process.platform !== "win32" && (code === "EIO" || code === "EAGAIN")) return;
					if (job.end) return;
					this.kill(job.id, "session");
					this.finish(job, { kind: "failed", message: "Terminal I/O error" });
				});
			} else {
				const child = spawn(program!, args, {
					cwd: options.cwd,
					env,
					windowsHide: true,
					stdio: ["ignore", "pipe", "pipe"],
					detached: process.platform !== "win32",
				});
				job.pid = child.pid;

				const take = (chunk: Buffer) => this.output(job, chunk);
				child.stdout?.on("data", take);
				child.stderr?.on("data", take);
				child.on("error", (error) => this.finish(job, { kind: "failed", message: error.message }));
				child.on("close", onExit);
			}
			if (job.pid) this.identify(job, job.pid);
		} catch (error) {
			this.finish(job, { kind: "failed", message: error instanceof Error ? error.message : String(error) });
		}
		this.persist();
		if (!job.end)
			job.reveal = setTimeout(() => {
				if (job.end || job.completion) return;
				job.visible = true;
				this.changed(job.sessionId);
			}, 500);
		return infoOf(job);
	}

	private output(job: Job, chunk: Buffer) {
		if (job.end) return;
		job.bytes += chunk.length;
		try {
			appendFileSync(job.logPath, chunk);
		} catch {
			// A full disk must not take the job down; what is in memory is still readable.
		}
		job.ring = Buffer.concat([job.ring, chunk]);
		if (job.ring.length > RING_BYTES) {
			const excess = job.ring.length - RING_BYTES;
			job.ring = job.ring.subarray(excess);
			job.dropped += excess;
		}
		if (job.follower) {
			job.cursor = job.bytes;
			const text = job.decoder.decode(chunk, { stream: true });
			if (text) job.follower(modelOutput(job, text));
		}
		this.wake(job);
	}

	private finish(job: Job, end: JobEnd) {
		if (job.end) return;
		job.end = end;
		if (job.follower) {
			const tail = job.decoder.decode();
			if (tail) job.follower(modelOutput(job, tail));
		}
		job.endedAt = Date.now();
		clearTimeout(job.reveal);
		job.pid = undefined;
		job.pty = undefined;
		this.persist();
		this.wake(job);
		this.prune(job.sessionId);
		this.changed(job.sessionId);
		for (const listener of this.endListeners) listener(infoOf(job));
	}

	private wake(job: Job) {
		for (const waiter of [...job.waiters]) waiter();
	}

	/** Resolves when the job has ended, `ms` passed, or `signal` fired, whichever is first. Ends nothing. */
	wait(id: string, ms: number, signal?: AbortSignal, reason: "end" | "foreground" | "output" = "end"): Promise<void> {
		const job = this.jobs.get(id);
		if (!job || job.end || ms <= 0 || signal?.aborted || (reason === "foreground" && job.detachRequested))
			return Promise.resolve();
		if (reason === "output") job.outputWaiters = (job.outputWaiters ?? 0) + 1;
		return new Promise((resolve) => {
			const done = () => {
				if (job.end === undefined && !expired && !signal?.aborted && !(reason === "foreground" && job.detachRequested))
					return;
				if (reason === "output" && !job.end) job.outputWaiters = (job.outputWaiters ?? 1) - 1;
				clearTimeout(timer);
				job.waiters.delete(done);
				signal?.removeEventListener("abort", done);
				resolve();
			};
			let expired = false;
			const timer = setTimeout(() => {
				expired = true;
				done();
			}, ms);
			job.waiters.add(done);
			signal?.addEventListener("abort", done, { once: true });
		});
	}

	/** Take a job's output as it comes, starting with what is unread. Returns how to stop; reading goes on from there. */
	follow(id: string, listener: (text: string) => void): () => void {
		const job = this.jobs.get(id);
		if (!job) return () => {};
		const unread = this.read(id);
		if (unread?.text) listener(unread.text);
		job.follower = listener;
		return () => {
			if (job.follower === listener) job.follower = undefined;
		};
	}

	/** Output since the last read, and move the reading mark past it. */
	read(id: string): JobRead | undefined {
		const job = this.jobs.get(id);
		if (!job) return undefined;
		if (job.end) job.collected = true;
		if (!job.notified && job.notice?.read) {
			const reserved = job.notice.read;
			job.notice.read = undefined;
			return reserved;
		}
		const from = Math.max(job.cursor, job.dropped);
		const skippedBytes = from - job.cursor;
		if (skippedBytes) {
			// Never join a partial character or title across missing output.
			job.decoder.decode();
			job.pendingTitle = undefined;
		}
		const text = job.decoder.decode(job.ring.subarray(from - job.dropped), { stream: !job.end });
		job.cursor = job.bytes;
		return { text: modelOutput(job, text), skippedBytes };
	}

	/** Reserve a small final read for delivery. Larger results stay at the cursor for job_output. */
	notify(id: string, inlineBytes: number, send: (read?: JobRead) => Promise<boolean>) {
		const job = this.jobs.get(id);
		if (
			!job?.end ||
			!job.completion ||
			job.completion === "collect" ||
			job.notice ||
			job.collected ||
			job.outputWaiters
		)
			return;
		job.notified = true;
		const read = job.bytes - job.cursor <= inlineBytes ? this.read(id) : undefined;
		const sent = send(read).then((ok) => {
			if (!ok) this.releaseNotice(id);
			return ok;
		});
		job.notice = { sent, read };
	}

	/** A UI-only receipt does not consume the inline read reserved for the model. */
	releaseNotice(id: string) {
		const job = this.jobs.get(id);
		if (!job?.notice) return;
		job.collected = false;
		job.notified = false;
		this.changed(job.sessionId);
	}

	/** A tool racing a notice waits only for admission, never for the model to answer it. */
	async collect(id: string, withdraw: () => Promise<boolean>) {
		const job = this.jobs.get(id);
		const notice = job?.notice;
		if (job && notice) {
			const reclaimed = !(await notice.sent) || !job.notified || (await withdraw());
			job.notice = undefined;
			if (reclaimed) job.notified = false;
			if (reclaimed && notice.read) {
				const read = notice.read;
				notice.read = undefined;
				job.collected = true;
				return read;
			}
		}
		return this.read(id);
	}

	/** Release only the original bash wait. The tool decides whether it observed an exit or detached. */
	requestBackground(id: string) {
		const job = this.jobs.get(id);
		if (!job || job.end || job.completion || job.detachRequested) return false;
		job.detachRequested = true;
		this.wake(job);
		return true;
	}
	requested(id: string) {
		return !!this.jobs.get(id)?.detachRequested;
	}
	hasOutputWaiter(id: string) {
		return !!this.jobs.get(id)?.outputWaiters;
	}

	input(id: string, chars: string) {
		const job = this.jobs.get(id);
		if (!job?.pty || !job.completion || job.end || job.killedBy)
			throw new Error("Input needs a live background job started with tty: true.");
		if (!chars || Buffer.byteLength(chars) > 65536) throw new Error("Send between 1 and 65536 bytes.");
		job.pty.write(chars);
	}

	/** Independent byte cursors for viewers. Clients decode chunks with a streaming UTF-8 decoder. */
	observe(id: string, sessionId: string, offset?: number) {
		const job = this.jobs.get(id);
		if (!job || job.sessionId !== sessionId) return;
		const start = Math.min(job.bytes, Math.max(job.dropped, offset ?? Math.max(0, job.bytes - 65536)));
		const data = job.ring.subarray(start - job.dropped, start - job.dropped + 65536);
		return {
			from: start,
			next: start + data.length,
			bytes: job.bytes,
			data: data.toString("base64"),
			ended: !!job.end,
		};
	}

	get(id: string): JobInfo | undefined {
		const job = this.jobs.get(id);
		return job && infoOf(job);
	}

	list(sessionId: string): JobInfo[] {
		return [...this.jobs.values()].filter((job) => job.sessionId === sessionId).map(infoOf);
	}

	/** The model was told the job goes on without it. */
	markBackground(id: string, completion: Completion, passive = false, submission?: number) {
		const job = this.jobs.get(id);
		if (!job || job.end || job.completion) return;
		clearTimeout(job.reveal);
		job.completion = completion;
		job.submission = submission;
		if (passive) job.passive = true;
		this.changed(job.sessionId);
	}

	/** Stopping a reply revokes its jobs' wake permission, even after a new prompt clears jobsQuiet. */
	silence(sessionId: string) {
		for (const job of this.jobs.values()) {
			if (job.sessionId === sessionId) job.passive = true;
		}
	}

	/** Stop a job's whole process tree. False when there is no such running job. */
	kill(id: string, by: Extract<JobEnd, { kind: "killed" }>["by"]): boolean {
		const job = this.jobs.get(id);
		if (!job?.pid || job.end || job.killedBy) return false;
		job.killedBy = by;
		signalGroup(job.pid, "SIGKILL");
		if (job.pty && process.platform === "win32") job.pty.kill();
		return true;
	}

	/** A session that is going away takes its jobs with it. */
	killSession(sessionId: string, by: "session" | "user" = "session") {
		for (const job of this.jobs.values()) if (job.sessionId === sessionId) this.kill(job.id, by);
	}

	dispose() {
		for (const job of this.jobs.values()) this.kill(job.id, "shutdown");
		rmSync(this.indexFile, { force: true });
	}

	onEnd(listener: (job: JobInfo) => void) {
		this.endListeners.add(listener);
	}

	onChanged(listener: (sessionId: string) => void) {
		this.changeListeners.add(listener);
	}

	private changed(sessionId: string) {
		for (const listener of this.changeListeners) listener(sessionId);
	}

	private prune(sessionId: string) {
		const finished = [...this.jobs.values()]
			.filter((job) => job.sessionId === sessionId && job.end)
			.sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0));
		if (finished.length <= MAX_FINISHED_PER_SESSION) return;
		// Short foreground calls must not immediately evict a result the model was told it could collect.
		// Protect at most half the history so old unread results cannot crowd out every recent command.
		const pending = new Set(finished.filter(uncollected).slice(-MAX_RUNNING_PER_SESSION));
		const oldest = finished.filter((job) => !pending.has(job));
		for (const job of oldest.slice(0, finished.length - MAX_FINISHED_PER_SESSION)) {
			this.jobs.delete(job.id);
			rmSync(job.logPath, { force: true });
		}
	}

	private identify(record: Job | Persisted, pid: number) {
		const identity = processIdentity(pid);
		if (identity instanceof Promise) {
			void identity.then((value) => {
				if (!value || (this.external.get(pid) !== record && this.jobs.get(record.id) !== record)) return;
				record.identity = value;
				this.persist();
			});
		} else record.identity = identity;
	}

	/** External agents own their I/O and lifecycle. Share only crash cleanup with shell jobs. */
	trackExternal(sessionId: string, id: string, command: string, pid: number) {
		const record = { id, sessionId, command, pid, external: true, startedAt: Date.now() };
		this.external.set(pid, record);
		this.identify(record, pid);
		this.persist();
		return () => {
			this.external.delete(pid);
			this.persist();
		};
	}

	private persist() {
		const running: Persisted[] = [...this.external.values()];
		for (const job of this.jobs.values()) {
			if (job.end || !job.pid) continue;
			running.push({
				id: job.id,
				sessionId: job.sessionId,
				pid: job.pid,
				branch: job.branch,
				identity: job.identity,
				command: job.command,
				startedAt: job.startedAt,
			});
		}
		try {
			if (running.length === 0) rmSync(this.indexFile, { force: true });
			else writeFileSync(this.indexFile, JSON.stringify(running));
		} catch {
			// Only costs the cleanup after a crash.
		}
	}
}

// Bun's stripVTControlCharacters leaves the ConPTY window title in PowerShell output.
// Strip OSC 0/1/2 (BEL or ST terminated) only from the model stream. Keep raw logs intact.
// biome-ignore lint/suspicious/noControlCharactersInRegex: OSC uses ESC and BEL.
const title = /\x1b\][012];[^\x07\x1b]*(?:\x07|\x1b\\)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: retain incomplete OSC until the next PTY chunk.
const partialTitle = /\x1b(?:\](?:[012](?:;[^\x07\x1b]{0,4096}\x1b?)?)?)?$/;

function modelOutput(job: Job, text: string) {
	if (!job.tty) return text;
	const input = (job.pendingTitle ?? "") + text;
	job.pendingTitle = job.end ? undefined : partialTitle.exec(input)?.[0];
	const complete = job.pendingTitle ? input.slice(0, -job.pendingTitle.length) : input;
	return stripVTControlCharacters(complete.replace(title, "")).replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

const uncollected = (job: Job) => !!job.completion && !!job.end && job.end.kind !== "killed" && !job.collected;

const infoOf = (job: Job): JobInfo => ({
	id: job.id,
	tty: job.tty,
	owner: job.owner,
	branch: job.branch,
	displayCommand: job.displayCommand,
	sessionId: job.sessionId,
	command: job.command,
	cwd: job.cwd,
	startedAt: job.startedAt,
	...(job.endedAt === undefined ? {} : { endedAt: job.endedAt }),
	...(job.end ? { end: job.end } : {}),
	visible: job.visible,
	background: job.completion !== undefined,
	completion: job.completion,
	submission: job.submission,
	...(job.passive ? { passive: true } : {}),
	uncollected: uncollected(job),
	...(job.notified ? { notified: true } : {}),
	logPath: job.logPath,
	bytes: job.bytes,
	permissionMode: job.permissionMode,
	sandboxed: job.sandboxed,
	...(job.callId ? { callId: job.callId } : {}),
});

/** Clients name a job by number; ids are six hex digits. */
export const processIdOf = (jobId: string) => Number.parseInt(jobId, 16);
export const jobIdOf = (processId: number) => processId.toString(16).padStart(6, "0");
