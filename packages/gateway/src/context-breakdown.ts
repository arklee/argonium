import type { ContextBreakdownCategory, ContextBreakdownCategoryKey, ContextBreakdownSnapshot } from "@argonium/shared";
import type { Message, Tool } from "@earendil-works/pi-ai";
import { convertResponsesTools } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { estimateContextTokens, estimateMessageTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai/utils/transcript";

// Share Pi Durable's compaction settings with the capacity display.
export const compactionTokens = { reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 32768 };

const hasGrammar = (tool: Tool) => tool.constrainedSampling && tool.constrainedSampling.type === "grammar";

// Pi stores both a grammar and its function fallback. Only one is sent.
function declaration(tool: Tool, grammarTools: boolean) {
	if (!hasGrammar(tool)) return tool;
	if (grammarTools) return convertResponsesTools([tool], { supportsOpenAIGrammarTools: true })[0]!;
	return { name: tool.name, description: tool.description, parameters: tool.parameters };
}

/** Apportion a measured total by estimated weights. Rounding the boundaries preserves the total. */
function apportion(weights: number[], total: number) {
	const sum = weights.reduce((n, w) => n + w, 0);
	let seen = 0,
		previous = 0;
	return weights.map((w) => {
		seen += w;
		const edge = sum ? Math.round((total * seen) / sum) : 0;
		const amount = edge - previous;
		previous = edge;
		return amount;
	});
}

/** Read only the active model context. Never send message bodies, tool arguments, file contents or credentials to the UI. */
export function contextBreakdown(
	sessionId: string,
	messages: readonly Message[],
	contextWindow: number,
	enabled: boolean,
	lastCompactionAt?: number,
	grammarTools = false,
): ContextBreakdownSnapshot {
	const groups = new Map<ContextBreakdownCategoryKey, Map<string, number>>();
	function add(key: ContextBreakdownCategoryKey, name: string, tokens: number) {
		if (!tokens) return;
		const group = groups.get(key) ?? new Map<string, number>();
		group.set(name, (group.get(name) ?? 0) + tokens);
		groups.set(key, group);
	}
	// System messages contain patches. Replaying them avoids counting replaced instructions and removed tools twice.
	const system = getCurrentSystemMessage(messages);
	if (system) {
		add("systemPrompt", "base", estimateMessageTokens({ ...system, sections: undefined, toolsAdded: undefined }));
		for (const [name, text] of Object.entries(system.sections ?? {})) {
			if (!text) continue;
			const key =
				name === "project-instructions" ? "memoryFiles" : /^skills?($|[.:/-])/i.test(name) ? "skills" : "systemPrompt";
			add(name === "mcp-servers" ? "mcpTools" : key, name, estimateTextTokens(text));
		}
		for (const tool of system.toolsAdded ?? []) {
			add(
				tool.name === "tool_search" || /^mcp(?:__|[.:/])/.test(tool.name) ? "mcpTools" : "systemTools",
				tool.name,
				estimateTextTokens(JSON.stringify(declaration(tool, grammarTools))),
			);
		}
	}
	const skillReads = new Map<string, string>();
	for (const m of messages) {
		if (m.role === "assistant") {
			for (const part of m.content) {
				if (part.type === "toolCall") {
					if (part.name === "read" && typeof part.arguments.path === "string") {
						const path = part.arguments.path.split(/[\\/]/);
						if (path.at(-1)?.toLowerCase() === "skill.md") skillReads.set(part.id, path.at(-2) ?? "SKILL.md");
					}
					add("toolCalls", part.name, estimateMessageTokens({ ...m, content: [part] }));
				} else
					add(
						"messages",
						part.type === "thinking" ? "thinking" : "assistant",
						estimateMessageTokens({ ...m, content: [part] }),
					);
			}
		} else if (m.role === "user") add("messages", "user", estimateMessageTokens(m));
		else if (m.role === "toolResult") {
			const skill = skillReads.get(m.toolCallId);
			if (skill && !m.isError) add("skills", skill, estimateMessageTokens(m));
			else add("toolCalls", m.toolName, estimateMessageTokens(m));
		}
	}
	const estimate = estimateContextTokens(messages);
	// Never subtract from measured usage. Only adjust Pi's serialized tool estimates after that boundary.
	let total = estimate.tokens;
	for (let i = (estimate.lastUsageIndex ?? -1) + 1; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role !== "system" || !message.toolsAdded?.some(hasGrammar)) continue;
		const tools = message.toolsAdded.map((tool) => declaration(tool, grammarTools));
		total += estimateTextTokens(JSON.stringify(tools)) - estimateTextTokens(JSON.stringify(message.toolsAdded));
	}
	const percent = (n: number) => (contextWindow > 0 ? (100 * n) / contextWindow : null);
	const entries = [...groups];
	const totals = apportion(
		entries.map(([, items]) => [...items.values()].reduce((n, w) => n + w, 0)),
		total,
	);
	const categories = entries
		.map(([key, group], i): ContextBreakdownCategory => {
			const tokens = totals[i]!;
			const parts = apportion([...group.values()], tokens);
			const items = [...group.keys()]
				.map((name, j) => ({ name, tokens: parts[j]! }))
				.sort((a, b) => b.tokens - a.tokens);
			return { key, tokens, percent: percent(tokens), items, count: items.length };
		})
		.sort((a, b) => b.tokens - a.tokens);
	const { reserveTokens, keepRecentTokens, backgroundTokens } = compactionTokens;
	const thresholdTokens = Math.max(0, contextWindow - reserveTokens - backgroundTokens);
	return {
		sessionId,
		contextWindow,
		totalTokens: total,
		percent: percent(total),
		estimated: estimate.lastUsageIndex === null || estimate.trailingTokens > 0,
		categories,
		lastCompactionAt,
		mode: { id: "active", label: "Active context" },
		autocompact: {
			enabled,
			reserveTokens,
			keepRecentTokens,
			thresholdTokens,
			remainingTokens: enabled ? Math.max(0, thresholdTokens - total) : null,
		},
	};
}
