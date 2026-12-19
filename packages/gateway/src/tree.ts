/**
 * The session tree: every turn of every branch of a session, as one tree.
 *
 * A session's branches are separate Durable conversations, each forked from another at some user message. A fork
 * holds its own copy of what came before it, so the tree is assembled by ordinal: a branch forked at user message
 * `n` shares everything before that message with the conversation it came from and owns the rest.
 */

import type { SessionTreeNode, SessionTreeSnapshot, SessionTreeStep, UsageInfo } from "@argonium/shared";
import type { Branch } from "./branches.ts";
import {
	type DurableEntry,
	type DurableMessage,
	type DurableView,
	isUserEntry,
	textOf,
	toolDisplay,
	usageOf,
	userText,
} from "./project.ts";

export interface TreeSource {
	conversationId: number | string;
	view: DurableView;
}

/** One node before it is placed: a turn (a user message and what answered it) or a compaction. */
interface Item {
	kind: "turn" | "compaction";
	/** User messages before this item in its conversation. */
	users: number;
	entries: DurableEntry[];
}

export interface TreeNodePlace {
	/** The conversation that owns the node. */
	conversationId: number | string;
	/** The node's last entry, as that conversation numbers it. */
	tailEntryId: string;
	/** User messages up to and including this node. */
	usersThrough: number;
}

export interface SessionTree {
	snapshot: SessionTreeSnapshot;
	/** Node ids from the root to the leaf of each conversation. */
	paths: Map<string, string[]>;
	places: Map<string, TreeNodePlace>;
}

const PREVIEW = 200;
const FULL = 20_000;
const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);
const messageOf = (entry: DurableEntry): DurableMessage | undefined => entry.model?.[entry.model.length - 1];

function itemsOf(view: DurableView): Item[] {
	const items: Item[] = [];
	let users = 0;
	for (const entry of view.entries) {
		if (isUserEntry(entry)) {
			items.push({ kind: "turn", users, entries: [entry] });
			users += 1;
		} else if (entry.kind === "pi.compaction") items.push({ kind: "compaction", users, entries: [entry] });
		else if (entry.kind === "pi.assistant" || entry.kind === "pi.tool-result") {
			const last = items[items.length - 1];
			if (last?.kind === "turn") last.entries.push(entry);
		}
	}
	return items;
}

/** Whether an item of a branch forked at user message `at` was there before the fork. */
const inherited = (item: Item, at: number) => (item.kind === "turn" ? item.users < at : item.users <= at);

function stepOf(conversationId: number | string, entry: DurableEntry, labels: Record<string, string>): SessionTreeStep {
	const message = messageOf(entry);
	const entryId = `${conversationId}:${entry.id}`;
	const base = { entryId, timestamp: message?.timestamp ?? 0, ...(labels[entryId] ? { label: labels[entryId] } : {}) };
	if (isUserEntry(entry)) {
		const text = userText(entry.data, message?.content);
		return { ...base, kind: "user", preview: clip(text, PREVIEW), fullText: clip(text, FULL) };
	}
	if (entry.kind === "pi.compaction") {
		const text = textOf(message?.content) || "Context compacted";
		return { ...base, kind: "compaction", preview: clip(text, PREVIEW), fullText: clip(text, FULL) };
	}
	if (entry.kind === "pi.tool-result") {
		const text = textOf(message?.content);
		return {
			...base,
			kind: "tool_result",
			preview: clip(text, PREVIEW),
			fullText: clip(text, FULL),
			...(message?.toolName ? { toolNames: [message.toolName] } : {}),
			...(message?.toolCallId ? { toolCallId: message.toolCallId } : {}),
			...(message?.isError ? { isError: true } : {}),
			...(message?.durationMs === undefined ? {} : { durationMs: message.durationMs }),
			...(message?.details ? { detailsJson: clip(JSON.stringify(message.details, null, 2), FULL) } : {}),
		};
	}
	const blocks = Array.isArray(message?.content) ? (message.content as Record<string, unknown>[]) : [];
	const text = textOf(message?.content);
	const calls = blocks.filter((block) => block.type === "toolCall");
	const thinking = blocks
		.filter((block) => block.type === "thinking")
		.map((block) => (block.redacted ? "[redacted]" : String(block.thinking ?? "")))
		.join("\n\n");
	const usage = message ? usageOf(message) : undefined;
	return {
		...base,
		kind: "llm_call",
		preview: clip(text || calls.map((call) => String(call.name)).join(", "), PREVIEW),
		fullText: clip(text, FULL),
		...(message?.model ? { model: message.model } : {}),
		...(calls.length
			? {
					toolNames: calls.map((call) => String(call.name)),
					toolCallCount: calls.length,
					toolCalls: calls.map((call) => {
						const display = toolDisplay(String(call.name), call.arguments);
						return {
							id: String(call.id),
							name: String(call.name),
							argsJson: clip(JSON.stringify(call.arguments ?? {}, null, 2), FULL),
							...(display ? { display } : {}),
						};
					}),
				}
			: {}),
		...(thinking ? { thinking: clip(thinking, FULL) } : {}),
		...(message?.stopReason ? { stopReason: message.stopReason } : {}),
		...(message?.stopReason === "error" ? { isError: true } : {}),
		...(message?.stopReason === "aborted" ? { aborted: true } : {}),
		...(usage ? { usage } : {}),
	};
}

function addUsage(total: UsageInfo | undefined, usage: UsageInfo | undefined): UsageInfo | undefined {
	if (!usage) return total;
	if (!total) return { ...usage };
	return {
		input: total.input + usage.input,
		output: total.output + usage.output,
		cacheRead: total.cacheRead + usage.cacheRead,
		cacheWrite: total.cacheWrite + usage.cacheWrite,
		totalTokens: total.totalTokens + usage.totalTokens,
		costTotal: total.costTotal + usage.costTotal,
	};
}

function nodeOf(conversationId: number | string, item: Item, labels: Record<string, string>): SessionTreeNode {
	const steps = item.entries.map((entry) => stepOf(conversationId, entry, labels));
	const head = steps[0]!;
	const tail = steps[steps.length - 1]!;
	const calls = steps.filter((step) => step.kind === "llm_call");
	const lastAnswer = calls.findLast((step) => step.fullText);
	const model = calls.findLast((step) => step.model)?.model;
	const totalUsage = calls.reduce<UsageInfo | undefined>((total, step) => addUsage(total, step.usage), undefined);
	const label = steps.find((step) => step.label)?.label;
	return {
		id: head.entryId,
		parentId: null,
		childIds: [],
		kind: item.kind,
		entryIds: steps.map((step) => step.entryId),
		headEntryId: head.entryId,
		tailEntryId: tail.entryId,
		...(item.kind === "turn" ? { userEntryId: head.entryId, userPreview: head.preview } : {}),
		timestamp: head.timestamp,
		...(label ? { label } : {}),
		...(lastAnswer ? { assistantPreview: lastAnswer.preview } : {}),
		toolCallCount: calls.reduce((count, step) => count + (step.toolCallCount ?? 0), 0),
		llmCallCount: calls.length,
		...(model ? { model } : {}),
		...(totalUsage ? { totalUsage } : {}),
		...(calls.some((step) => step.isError) ? { isError: true } : {}),
		...(calls.at(-1)?.aborted ? { aborted: true } : {}),
		steps,
		isOnActivePath: false,
		isActiveLeaf: false,
	};
}

/**
 * `sources`: every conversation of the session, a conversation always after the one it was forked from.
 * `labels`: bookmarks by step id.
 */
export function sessionTree(
	sessionId: string,
	sources: readonly TreeSource[],
	branches: readonly Branch[],
	current: number | string,
	labels: Record<string, string> = {},
): SessionTree {
	const nodes = new Map<string, SessionTreeNode>();
	const paths = new Map<string, string[]>();
	const places = new Map<string, TreeNodePlace>();
	const rootIds: string[] = [];
	// What each placed item was, to decide what a fork of its conversation inherits.
	const itemOf = new Map<string, Item>();

	for (const source of sources) {
		const key = String(source.conversationId);
		const branch = branches.find((candidate) => String(candidate.conversationId) === key);
		const parentPath = branch ? paths.get(String(branch.parent)) : undefined;
		const at = branch && parentPath ? branch.at : 0;
		const path = (parentPath ?? []).filter((id) => inherited(itemOf.get(id)!, at));
		for (const item of itemsOf(source.view)) {
			if (parentPath && inherited(item, at)) continue;
			const node = nodeOf(source.conversationId, item, labels);
			const parent = path[path.length - 1];
			node.parentId = parent ?? null;
			if (parent) nodes.get(parent)!.childIds.push(node.id);
			else rootIds.push(node.id);
			nodes.set(node.id, node);
			itemOf.set(node.id, item);
			places.set(node.id, {
				conversationId: source.conversationId,
				tailEntryId: String(item.entries[item.entries.length - 1]!.id),
				usersThrough: item.users + (item.kind === "turn" ? 1 : 0),
			});
			path.push(node.id);
		}
		paths.set(key, path);
	}

	const active = paths.get(String(current)) ?? [];
	for (const id of active) nodes.get(id)!.isOnActivePath = true;
	const leaf = active[active.length - 1];
	if (leaf) nodes.get(leaf)!.isActiveLeaf = true;
	return {
		snapshot: {
			sessionId,
			activeLeafId: leaf ?? null,
			rootIds,
			nodes: [...nodes.values()],
			branchCount: [...nodes.values()].filter((node) => node.childIds.length === 0).length,
		},
		paths,
		places,
	};
}

/**
 * Where navigating to a node leads: an existing conversation that ends there (or, with `toLatestLeaf`, the newest
 * one passing through it), else the conversation to fork and how much of it to keep.
 */
export function navigationTarget(
	tree: SessionTree,
	nodeId: string,
	toLatestLeaf: boolean,
): { show: string } | { fork: TreeNodePlace } | undefined {
	const place = tree.places.get(nodeId);
	if (!place) return undefined;
	const through = [...tree.paths].filter(([, path]) => path.includes(nodeId));
	const ending = through.filter(([, path]) => path[path.length - 1] === nodeId);
	const found = (toLatestLeaf ? through : ending).at(-1);
	return found ? { show: found[0] } : { fork: place };
}
