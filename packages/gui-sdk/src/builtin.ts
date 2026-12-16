/** Workspace only. Never exposed to a downloaded module, regardless of its namespace. */
import type { Dispose, GuiHost, SessionScope } from "./index.ts";

export interface BuiltinHost extends GuiHost {
	/**
	 * Plan Mode toggle only: reads and changes the owner's backend-enforced tool policy (D50).
	 * Keep private until policy changes have explicit user authorization and a scoped public capability.
	 */
	readonly planMode?: {
		useActive(scope: SessionScope): boolean | undefined;
		setActive(scope: SessionScope, active: boolean): Promise<void>;
	};
}
/** Native controls need access to session reports or MCP credentials and config. These remain
 * Web-only until the host supports reusable controls without granting either privilege. */
export interface NativeHeader {
	readonly id: "diagnostics" | "mcp";
	readonly header: "status" | "controls";
	readonly extensionId?: string;
}
export type BuiltinDefinition =
	| NativeHeader
	/** Native subagent transcripts, approvals, settings and parent RPCs stay in Web. External sources
	 * only supply their own summaries, text conversations and actions through Gui.subagents. */
	| { readonly id: "subagents"; readonly subagents: true }
	/** Rendering stored images needs a host-owned attachment lookup. Never expose it as a general file service. */
	| { readonly id: "media"; readonly renderers: true }
	| {
			readonly id: string;
			readonly extensionId?: string;
			readonly namespace?: string;
			readonly capabilities: readonly string[];
			load(): Promise<{ default: (host: BuiltinHost) => undefined | Dispose }>;
	  };
