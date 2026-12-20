import type { SystemMessage, Tool } from "@earendil-works/pi-ai";
import { getToolStateChanges } from "@earendil-works/pi-ai/utils/transcript";
import { codemodeSection } from "@earendil-works/pi-codemode/discovery";
import { type Agent, type ToolRegistration, wrapTool } from "@earendil-works/pi-durable";
import { discoveryCatalog } from "@earendil-works/pi-durable/codemode";

export type WorkflowPhase = "ordinary" | "plan" | "goal" | "report";

function nextPhase(phase: WorkflowPhase, { sections }: SystemMessage, child: boolean): WorkflowPhase {
	const plan = child ? sections?.research : sections?.plan_mode;
	if (sections?.goal_report) return "report";
	if (sections?.goal) return "goal";
	if (plan) return "plan";
	if (sections?.goal_report === null || sections?.goal === null || plan === null) return "ordinary";
	return phase;
}

/** Project each historical declaration in its own phase, not in today's workflow state.
 * Sections are deltas: an omitted key keeps the phase, while null removes the section. */
export function workflowToolReplay(project: (tools: Tool[], phase: WorkflowPhase) => Tool[], child = false) {
	const canonical = new Map<string, Tool>();
	let phase: WorkflowPhase = "ordinary";
	let inherited = child;
	return (message: SystemMessage): SystemMessage => {
		// Forks retain parent system deltas. Strip instructions, not user/assistant history or the stored transcript.
		if (child && message.sections) {
			const sections = { ...message.sections };
			if (sections.subagent) inherited = false;
			for (const key of ["plan_mode", "goal", "goal_report", "task_updates", "agent-types"]) delete sections[key];
			if (inherited) {
				delete sections["tool-rules"];
				delete sections.codemode;
			}
			message = { ...message, sections };
		}
		const next = nextPhase(phase, message, child);
		if (next === phase && !message.toolsAdded && !message.toolsRemoved) return message;
		const before = project([...canonical.values()], phase);
		for (const tool of message.toolsRemoved ?? []) canonical.delete(tool.name);
		for (const tool of message.toolsAdded ?? []) canonical.set(tool.name, tool);
		phase = next;
		const { toolsAdded, toolsRemoved } = getToolStateChanges(before, project([...canonical.values()], phase));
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
