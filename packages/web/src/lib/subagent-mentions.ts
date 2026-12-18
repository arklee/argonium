import type { AgentClient, SessionState, SubagentRecord } from "@argonium/shared";

export function canMention(state: SessionState | undefined): boolean {
	return (
		!!state &&
		!state.readOnly &&
		state.builtinSubagentTools !== false &&
		!state.yieldedBuiltins?.includes("builtin:subagent") &&
		(!state.loadedExtensions || state.loadedExtensions.includes("builtin:subagent"))
	);
}

export function canRunExternal(state: SessionState | undefined): boolean {
	return !!state && !state.readOnly && !state.planMode?.active && state.permissionMode !== "read-only";
}

/** Old sessions may have an instance named after a type, which the gateway always treats as a new task. */
export function instanceMention(record: SubagentRecord, types: Set<string>) {
	const key = record.handle.toLowerCase();
	return key === "main" || key === record.agent.toLowerCase() || types.has(key) ? record.id : record.handle;
}

type MentionRoute = { kind: "blocked" } | { kind: "mention"; target: string } | { kind: "prompt"; text: string };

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
		const instance = state.subagents?.find((record) => record.id === key || record.handle.toLowerCase() === key);
		if (instance) {
			if (instance.external && !canRunExternal(state)) return { kind: "blocked" };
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
		const type = agents.find((agent) => agent.name.toLowerCase() === key);
		// Never silently forward an external task to the parent when permissions forbid the requested target.
		if (type?.transport && !canRunExternal(state)) return { kind: "blocked" };
		if (type) return { kind: "mention", target: token };
	} catch {
		// Fall back to a normal prompt.
	}
	return { kind: "prompt", text };
}
