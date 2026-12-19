import { log } from "../config.ts";
import { loadBunPty } from "./bun-pty.ts";

export type TerminalSpawn = (
	shell: string,
	args: string[],
	options: { cwd: string; cols: number; rows: number; env: NodeJS.ProcessEnv; name: string },
) => {
	process: string;
	onData(listener: (text: string) => void): { dispose(): void };
	onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
	write(data: string | Buffer): void;
	resize(cols: number, rows: number): void;
	kill(signal?: string): void;
	pid?: number;
	on?: (event: "error", listener: (error: unknown) => void) => unknown;
};
let loaded: { spawn: TerminalSpawn | undefined } | undefined;

// Cache missing terminal support so the rest of the gateway can still run.
export function loadTerminalSpawn(load: () => TerminalSpawn = loadBunPty): TerminalSpawn | undefined {
	if (!loaded) {
		try {
			loaded = { spawn: load() };
		} catch {
			log("Terminal support unavailable: Bun.Terminal missing");
			loaded = { spawn: undefined };
		}
	}
	return loaded.spawn;
}
