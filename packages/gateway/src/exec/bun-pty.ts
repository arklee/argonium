import { constants } from "node:os";
import type { TerminalSpawn } from "./pty.ts";

// The small runtime interface also lets tests drive process exit and PTY EOF independently.
interface Terminal {
	close(): void;
	write(data: string | Buffer): number;
	resize(cols: number, rows: number): void;
}
interface Child {
	pid: number;
	terminal: Terminal;
	kill(signal?: string): void;
}
interface Runtime {
	Terminal: unknown;
	spawn(
		argv: string[],
		options: {
			cwd: string;
			env: NodeJS.ProcessEnv;
			terminal: {
				cols: number;
				rows: number;
				data(terminal: Terminal, bytes: Uint8Array): void;
				exit(): void;
			};
			onExit(child: Child, code: number | null, signal: NodeJS.Signals | null): void;
		},
	): Child;
}

type Exit = { exitCode: number; signal?: number };

export function bunPty(runtime: Runtime): TerminalSpawn {
	return (shell, args, options) => {
		const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
		const dataListeners = new Set<(data: string) => void>();
		const exitListeners = new Set<(exit: Exit) => void>();
		let early = "";
		let eof = false;
		let finished = false;
		let result: Exit | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		function emit(data: string) {
			if (!data) return;
			if (!dataListeners.size) early += data;
			for (const listener of dataListeners) listener(data);
		}
		function finish() {
			if (!result || finished) return;
			finished = true;
			clearTimeout(timer);
			emit(decoder.decode());
			child.terminal.close();
			for (const listener of exitListeners) listener(result);
			exitListeners.clear();
			dataListeners.clear();
		}
		const child = runtime.spawn([shell, ...args], {
			cwd: options.cwd,
			env: { ...options.env, TERM: options.name },
			terminal: {
				cols: options.cols,
				rows: options.rows,
				data(_, bytes) {
					if (!finished) emit(decoder.decode(bytes, { stream: true }));
				},
				exit() {
					eof = true;
					if (result) queueMicrotask(finish);
				},
			},
			onExit(_, code, signal) {
				result = { exitCode: code ?? 0, signal: signal ? constants.signals[signal] : undefined };
				// Process exit and PTY EOF are independent. A descendant may hold the slave open.
				if (eof) queueMicrotask(finish);
				else timer = setTimeout(finish, 1000);
			},
		});
		return {
			process: shell,
			pid: child.pid,
			onData(listener) {
				dataListeners.add(listener);
				if (early) {
					listener(early);
					early = "";
				}
				return { dispose: () => dataListeners.delete(listener) };
			},
			onExit(listener) {
				if (finished && result) listener(result);
				else exitListeners.add(listener);
				return { dispose: () => exitListeners.delete(listener) };
			},
			write(data) {
				if (result || eof) throw new Error("Terminal has exited");
				child.terminal.write(data);
			},
			resize(cols, rows) {
				if (!result && !eof) child.terminal.resize(cols, rows);
			},
			kill(signal) {
				if (!result) child.kill(signal);
			},
		};
	};
}

export function loadBunPty() {
	const runtime = (globalThis as typeof globalThis & { Bun?: Runtime }).Bun;
	if (!runtime?.Terminal) throw new Error("Bun.Terminal unavailable");
	return bunPty(runtime);
}
