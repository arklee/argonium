import { createRequire } from "node:module";
import type { IPty, spawn } from "@lydell/node-pty";
import { log } from "../config.ts";

export type TerminalSpawn = (
	shell: string,
	args: string[],
	options: Parameters<typeof spawn>[2],
) => Pick<IPty, "process" | "onData" | "onExit" | "write" | "resize" | "kill"> & {
	pid?: number;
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
