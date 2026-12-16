import type { ComponentType } from "react";
import type { Dispose } from "./index.ts";

/** Snapshot of one call, including a nested call. The host retains attachments, approvals and raw output. */
export interface ToolRecord {
	readonly toolCallId: string;
	readonly parentToolCallId?: string;
	readonly name: string;
	readonly source: string;
	readonly args?: unknown;
	readonly argsText?: string;
	readonly status: "pending" | "running" | "done" | "error" | "blocked";
	readonly output?: string;
}

export interface MessageRecord {
	readonly id: string;
	readonly customType: string;
	readonly timestamp: number;
	readonly text?: string;
}

/** Register during activation. Each component receives a copy, never a session, preview or action handle. */
export interface Renderers {
	/** Exact pi package source (npm:… or git:…) and tool name. Ambiguous sources use the native display. */
	tool(entry: { source: string; name: string; component: ComponentType<{ tool: ToolRecord }> }): Dispose;
	/** Custom messages only. Use your namespace or namespace:subtype as the custom type. */
	message(entry: { customType: string; component: ComponentType<{ message: MessageRecord }> }): Dispose;
}
