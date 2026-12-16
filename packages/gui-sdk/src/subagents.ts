import type { ConversationSource, Dispose, SessionScope } from "./index.ts";

/** A provider owns these ids within one parent session. Omit unsupported actions, including after completion. */
export interface SubagentItem {
	readonly id: string;
	readonly handle: string;
	readonly agent: string;
	readonly description: string;
	readonly status: "queued" | "running" | "completed" | "failed" | "stopped" | "interrupted";
	readonly activity?: string;
	readonly resultPreview?: string;
	readonly error?: string;
	readonly conversation?: ConversationSource;
	readonly stop?: () => Promise<void>;
	readonly steer?: (text: string) => Promise<void>;
}

/** A pure projection of this extension's session state. Actions can use the bound scope's extension port. */
export type SubagentSource = (state: unknown, scope: SessionScope) => readonly SubagentItem[];

export interface Subagents {
	register(source: SubagentSource): Dispose;
}
