import type { AgentClient, SessionState } from "@argonium/shared";

export function canMention(state: SessionState | undefined): boolean {
	return (
		!!state &&
		!state.readOnly &&
		state.builtinSubagentTools !== false &&
		!state.yieldedBuiltins?.includes("builtin:subagent") &&
		(!state.loadedExtensions || state.loadedExtensions.includes("builtin:subagent"))
	);
}

type MentionRoute = { kind: "mention"; target: string } | { kind: "prompt"; text: string };

/**
 * A leading `@target message` goes straight to that subagent (`subagents.mention`) when target is an
 * agent name or an earlier run's name / session id in this session; `@main ` forces the main model.
 * Anything else (file references like `@src/a.ts`, unknown names, a bare `@name`) is a normal prompt.
 */
export async function routeMention(
	c: AgentClient,
	state: SessionState,
	text: string,
	streamingBehavior: "steer" | "followUp" | undefined,
	imageCount: number,
): Promise<MentionRoute> {
	const match = /^@([A-Za-z0-9][\w.-]*)\s+(\S[\s\S]*)$/.exec(text);
	if (!match) return { kind: "prompt", text };
	const token = match[1]!;
	if (token.toLowerCase() === "main") return { kind: "prompt", text: match[2]! };
	if (!canMention(state)) return { kind: "prompt", text };
	const key = token.toLowerCase();
	if (c.hasCapability("subagents.async")) {
		// Background subagents: `@handle` reaches one of this session's subagents and `@type` starts one, even
		// while the main agent runs (nothing waits on the parent).
		if (imageCount > 0) return { kind: "prompt", text };
		if (state.subagents?.some((record) => record.handle.toLowerCase() === key || record.id === token)) {
			return { kind: "mention", target: token };
		}
	} else if (streamingBehavior || imageCount > 0 || state.status !== "idle") {
		return { kind: "prompt", text };
	}
	for (const item of state.items) {
		if (item.kind !== "assistant") continue;
		for (const block of item.blocks) {
			if (block.type !== "toolCall" || block.display?.kind !== "subagent") continue;
			for (const run of block.display.runs) {
				if (run.runName?.toLowerCase() === key || run.sessionId === token) return { kind: "mention", target: token };
			}
		}
	}
	try {
		const { agents } = await c.request("subagents.list", { cwd: state.cwd });
		if (agents.some((agent) => agent.name.toLowerCase() === key)) return { kind: "mention", target: token };
	} catch {
		// Fall back to a normal prompt.
	}
	return { kind: "prompt", text };
}
