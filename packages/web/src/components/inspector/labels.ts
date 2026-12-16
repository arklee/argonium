import type {
	SessionTreeCallSummary,
	SessionTreeNestedCall,
	SessionTreeNodeSummary,
	SessionTreeStepSummary,
	SessionTreeToolCall,
} from "@argonium/shared";
import type { t as i18nT } from "@/i18n";
import { type PairedToolCall, summarizeToolArgs } from "@/lib/tree-steps";

/** Whether the call runs a script that calls other tools (their nested calls are what actually ran). */
export function isScriptCall(call: SessionTreeToolCall | SessionTreeCallSummary): boolean {
	const kind = "display" in call ? call.display?.kind : "displayKind" in call ? call.displayKind : undefined;
	return kind === "script" || kind === "script_wait";
}

// The backend's preview for a user message with no text and no images (session-tree.ts).
const EMPTY_USER_PREVIEW = "(empty)";

// How the backend words the message that hands subagent results to the model (subagent/outbox.ts).
const SUBAGENT_RESULTS = "<subagent_notification>";

/**
 * The handles of the subagents whose results this entry handed to the model, or undefined for any other node.
 * The model resumes on its own after it, as the chat shows (decisions D55): drawn as a divider, not a turn.
 */
export function subagentResultHandles(node: SessionTreeNodeSummary): string[] | undefined {
	if (node.kind !== "entry") return undefined;
	const step = node.steps.find((s) => s.kind === "custom" && s.preview.startsWith(SUBAGENT_RESULTS));
	if (!step) return undefined;
	return (
		step.subagentHandles ??
		Array.from(
			("fullText" in step && typeof step.fullText === "string" ? step.fullText : step.preview).matchAll(
				/<agent [^>]*\bhandle="([^"]*)"/g,
			),
			(m) => m[1] ?? "",
		)
	).map((handle) =>
		handle
			.replace(/&quot;/g, '"')
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&amp;/g, "&"),
	);
}

/** A turn started without a prompt of its own (e.g. "continue"): show what the assistant did instead. */
export function isContinuedTurn(node: SessionTreeNodeSummary): boolean {
	return node.kind === "turn" && (!node.userPreview || node.userPreview === EMPTY_USER_PREVIEW);
}

export function nodeTitle(node: SessionTreeNodeSummary, t: typeof i18nT): string {
	if (node.kind === "compaction") return t("tree.milestone.compaction");
	if (node.kind === "branch_summary") return t("tree.milestone.branchSummary");
	const handles = subagentResultHandles(node);
	if (handles)
		return handles.length
			? t("inspector.subagentResultsFrom", { names: handles.join(", ") })
			: t("inspector.subagentResults");
	if (isContinuedTurn(node)) return node.assistantPreview ?? t("inspector.continuedTurn");
	return node.userPreview ?? node.assistantPreview ?? t("tree.emptyTurn");
}

export function summarizeNestedCalls(calls: readonly SessionTreeNestedCall[]): string {
	const counts = new Map<string, number>();
	for (const call of calls) counts.set(call.name, (counts.get(call.name) ?? 0) + 1);
	return [...counts.entries()].map(([name, count]) => (count > 1 ? `${name} × ${count}` : name)).join(", ");
}

/** The name to show for a call: the tools a script ran (with `via` the script tool), or the tool itself. */
export function toolCallTitle(pc: PairedToolCall): { title: string; via?: string } {
	const nested = pc.result?.nestedCalls;
	if (nested && nested.length > 0) return { title: summarizeNestedCalls(nested), via: pc.call.name };
	return { title: pc.call.name };
}

/** The script a script call ran, as the backend described it. */
export function scriptSource(call: SessionTreeToolCall): { source: string; language: string } | undefined {
	const display = call.display;
	if (display?.kind !== "script" || !display.source.trim()) return undefined;
	return { source: display.source, language: display.language };
}

function argumentHint(call: { argsHint?: string } | undefined) {
	if (!call) return;
	return (
		call.argsHint ??
		("argsJson" in call && typeof call.argsJson === "string" ? summarizeToolArgs(call.argsJson, 80) : undefined)
	);
}
/** What a request did in a few words: "bash × 4", "read × 2, bash"; with the one call's arguments when alone. */
export function requestSummary(calls: readonly PairedToolCall<SessionTreeStepSummary>[]): {
	tools: string;
	args?: string;
	script: boolean;
} {
	const names: string[] = [];
	let only: string | undefined;
	let script = false;
	for (const pc of calls) {
		const nested = pc.result?.nestedCalls;
		if (isScriptCall(pc.call)) script = true;
		if (nested?.length) {
			for (const nc of nested) names.push(nc.name);
			only = nested.length === 1 ? argumentHint(nested[0]) : undefined;
		} else {
			names.push(pc.call.name);
			only = argumentHint(pc.call);
		}
	}
	const counts = new Map<string, number>();
	for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	const tools = [...counts].map(([name, count]) => (count > 1 ? `${name} × ${count}` : name)).join(", ");
	const args = names.length === 1 && only ? only : undefined;
	return { tools, ...(args ? { args } : {}), script };
}
