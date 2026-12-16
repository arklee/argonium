/**
 * What a session's work may touch. The one place that answers it: the shell, background jobs, the file tools and
 * scripts all ask here, so they cannot disagree (docs/harness-execution-design.md).
 *
 * `confine` wraps a command for the operating system to enforce the policy. No backend exists yet, so every policy
 * reports `enforcement: "none"` and commands run as they are; the approval gate is what stands in between.
 */

import type { PermissionMode } from "@argonium/shared";

export interface ExecPolicy {
	mode: PermissionMode;
	/** Folders the work may change: the project, and scratch space of its own. */
	writableRoots: string[];
	/** Never readable, whatever else is granted: the gateway's own data and keys. */
	readDeny: string[];
	/** Not restricted yet. */
	network: "open";
	/** How much of this the operating system holds the process to. */
	enforcement: "full" | "partial" | "none";
}

export function policyFor(session: { mode: PermissionMode; cwd: string; home: string }): ExecPolicy {
	return {
		mode: session.mode,
		writableRoots: session.mode === "read-only" ? [] : [session.cwd],
		readDeny: [session.home],
		network: "open",
		enforcement: "none",
	};
}

/** The command as the operating system should start it under `policy`. A policy fixed here holds for the process's life. */
export function confine(argv: readonly string[], _policy: ExecPolicy): string[] {
	return [...argv];
}
