import type { SystemMessage, Tool } from "@earendil-works/pi-ai";
import { getToolStateChanges } from "@earendil-works/pi-ai/utils/transcript";
import { codemodeSection } from "@earendil-works/pi-codemode/discovery";
import { type Agent, type ToolRegistration, wrapTool } from "@earendil-works/pi-durable";
import { discoveryCatalog } from "@earendil-works/pi-durable/codemode";

/** Replay Plan transitions at their original position. Durable records the canonical tools, not our shell policy. */
export function planToolReplay(project: (tools: Tool[], planning: boolean) => Tool[], child = false) {
	const canonical = new Map<string, Tool>();
	let planning = false;
	let inherited = child;
	return (message: SystemMessage): SystemMessage => {
		// Forks retain parent system deltas. Strip instructions, not user/assistant history or the stored transcript.
		if (child && message.sections) {
			const sections = { ...message.sections };
			if (sections.subagent) inherited = false;
			for (const key of ["plan_mode", "goal", "task_updates", "agent-types"]) delete sections[key];
			if (inherited) {
				delete sections["tool-rules"];
				delete sections.codemode;
			}
			message = { ...message, sections };
		}
		const plan = child ? message.sections?.research : message.sections?.plan_mode;
		const changed = plan !== undefined && Boolean(plan) !== planning;
		const before = changed ? project([...canonical.values()], planning) : undefined;
		for (const tool of message.toolsRemoved ?? []) canonical.delete(tool.name);
		for (const tool of message.toolsAdded ?? []) canonical.set(tool.name, tool);
		if (!before)
			return message.toolsAdded ? { ...message, toolsAdded: project(message.toolsAdded, planning) } : message;
		planning = Boolean(plan);
		const { toolsAdded, toolsRemoved } = getToolStateChanges(before, project([...canonical.values()], planning));
		const result = { ...message };
		if (toolsAdded.length) result.toolsAdded = toolsAdded;
		else delete result.toolsAdded;
		if (toolsRemoved.length) result.toolsRemoved = toolsRemoved;
		else delete result.toolsRemoved;
		return result;
	};
}

// Private registration metadata survives Durable's tool wrappers, not JSON tool declarations or MCP input.
const guidelines = Symbol("promptGuidelines");
type GuidedTool = ToolRegistration & { [guidelines]?: readonly string[] };

export function withGuidelines<T extends ToolRegistration>(tool: T, ...lines: string[]) {
	return { ...tool, [guidelines]: lines };
}

export function toolRules(tools: readonly GuidedTool[]) {
	const lines = new Set<string>();
	for (const tool of tools) {
		for (const line of tool[guidelines] ?? []) {
			if (line.trim()) lines.add(line.trim());
		}
	}
	return Array.from(lines, (line) => `- ${line}`).join("\n") || undefined;
}

/** Change callers before Durable diffs the tool set. Never filter old declarations by today's script mode. */
export function scriptModeWraps(tools: readonly ToolRegistration[], only: () => boolean) {
	return tools
		.filter((tool) => !tool.callers || (tool.callers.includes("tools") && tool.callers.includes("model")))
		.map((tool) => wrapTool(tool, (base) => (only() ? { ...base, callers: ["tools"] } : base)));
}

/** Script discovery and the inline declarations in Only mode carry the rules of the tool they describe. */
export function scriptDeclaration(tool: ToolRegistration) {
	const rules = toolRules([tool]);
	return rules ? { ...tool, description: `${tool.description}\n\n${rules}` } : tool;
}

export function scriptOnlySection(agent: Agent) {
	const callable = agent.callable.filter((tool) => !tool.deferred);
	const inline = new Set(callable.filter((tool) => !tool.name.startsWith("mcp__")).map((tool) => tool.name));
	const catalog = discoveryCatalog({ ...agent, callable });
	const declarations = codemodeSection(catalog, 0, inline);
	if (!declarations) return;
	return [
		"Call the tools below with `await tools.<name>(args)` inside codemode. Other directly offered tools are not script APIs.",
		...(agent.tools.some((tool) => tool.name === "tool_search")
			? ["After tool_search, look up loaded MCP tools with `await api(name)` and call them in scripts."]
			: []),
		declarations,
	].join("\n");
}
