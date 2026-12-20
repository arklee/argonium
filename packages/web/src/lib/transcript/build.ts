import type { FileDiff, SessionState, TodoSnapshot, ToolDisplay, TranscriptItem, TurnDiff } from "@argonium/shared";
import { resolveFilePaths } from "@/lib/file-links";
import { childToolsOf, displayFor, mediaKind } from "@/tools/registry";
import { isJobNotice, type JobLinks, linkJobs } from "./jobs";
import { combineReplacements } from "./review";
import type {
	AssistantItem,
	BuildOptions,
	CallRef,
	CategoryCount,
	Group,
	NoticeItem,
	Segment,
	Step,
	ToolCategory,
	Tools,
	Turn,
	TurnEntry,
	UserItem,
} from "./types";

/**
 * Shell and subagent results that resume the model continue its turn (D55).
 * Passive notices, held results and `@` runs still end it.
 */
export function continuesTurn(item: TranscriptItem): item is NoticeItem {
	return (
		item.kind === "notice" &&
		((!!item.shell && !item.shell.passive) ||
			(item.variant === "subagent" && item.subagent?.event === "results" && !item.subagent.held))
	);
}

/** An assistant message that ended in error or was stopped: nothing continues the turn past it. */
function brokeOff(item: AssistantItem): boolean {
	return item.stopReason === "aborted" || item.stopReason === "error" || Boolean(item.errorMessage);
}

/** Builds transcript turns and standalone items from the authoritative item stream. */
export function buildSegments(items: readonly TranscriptItem[], tools: Tools, options: BuildOptions): Segment[] {
	return scan(items, tools, options, linkJobs(items, tools), 0);
}

interface Boundary {
	start: number;
	end: number;
	user: UserItem | undefined;
	roots: string[];
}

function scan(
	items: readonly TranscriptItem[],
	tools: Tools,
	options: BuildOptions,
	jobs: JobLinks,
	index: number,
	user?: UserItem,
	bounds?: Boundary[],
): Segment[] {
	const segments: Segment[] = [];
	while (index < items.length) {
		const start = index;
		const item = items[index];
		if (!item) break;
		if (item.kind !== "assistant") {
			if (item.kind === "user") user = item;
			else if (user?.todoCarry && items[start - 1]?.kind === "assistant") user = { ...user, todoCarry: undefined };
			const remaining = item.kind === "notice" ? jobs.notices.get(item) : undefined;
			segments.push({ type: "item", item: remaining ?? item, ...(remaining === null && { hidden: true }) });
			index++;
			bounds?.push({ start, end: index, user, roots: [] });
			continue;
		}
		// A retry keeps the question for review, not its earlier steer handoff.
		if (item.todoResume && user?.todoCarry) user = { ...user, todoCarry: undefined };
		const parts: TurnPart[] = [];
		let lastAssistant: AssistantItem | undefined;
		for (let next = items[index]; next; next = items[index]) {
			if (next.kind === "assistant") {
				if (next.todoResume && lastAssistant) break;
				lastAssistant = next;
			} else {
				if (next.kind !== "notice" || !lastAssistant || brokeOff(lastAssistant)) break;
				// A passive receipt in another tool loop isn't a new stretch. After a final reply it
				// still forms a boundary, even if its evidence is rendered on a much earlier command.
				const inLoop =
					lastAssistant.streaming ||
					lastAssistant.stopReason === "toolUse" ||
					(!lastAssistant.stopReason && lastAssistant.blocks.some((b) => b.type === "toolCall"));
				if (!continuesTurn(next) && !(inLoop && jobs.notices.get(next) === null)) break;
			}
			parts.push(next);
			index++;
		}
		if (bounds) {
			const roots: string[] = [];
			for (const part of parts)
				if (part.kind === "assistant")
					for (const block of part.blocks) if (block.type === "toolCall") roots.push(block.toolCallId);
			bounds.push({ start, end: index, user, roots });
		}
		segments.push({
			type: "turn",
			turn: buildTurn(parts, user, tools, options, jobs, options.running && index === items.length),
		});
	}
	return segments;
}

type TurnPart = AssistantItem | NoticeItem;

interface SegmentProjection {
	items: readonly TranscriptItem[];
	tools: Tools;
	options: BuildOptions;
	jobs: JobLinks;
	bounds: Boundary[];
	segments: Segment[];
}

// A removed or reparented child can affect both its former script and its new one.
function changedCalls(before: Tools, after: Tools) {
	const dirty = new Set<string>();
	for (const tools of [before, after]) {
		const visited = new Set<string>();
		for (const id of Object.keys(tools)) {
			if (before[id] === after[id]) continue;
			let parent: string | undefined = id;
			while (parent && !visited.has(parent)) {
				visited.add(parent);
				dirty.add(parent);
				parent = tools[parent]?.parentToolCallId;
			}
		}
	}
	return dirty;
}

/** Immutable, one-frame projection. As in Transcript, pinning must depend only on the call and its own tools. */
export function projectSegments(
	items: readonly TranscriptItem[],
	tools: Tools,
	options: BuildOptions,
	previous?: SegmentProjection,
): SegmentProjection {
	const full = (jobs = linkJobs(items, tools)) => {
		const bounds: Boundary[] = [];
		return { items, tools, options, jobs, bounds, segments: scan(items, tools, options, jobs, 0, undefined, bounds) };
	};
	if (
		!previous ||
		previous.options.isPinned !== options.isPinned ||
		items.length < previous.items.length ||
		// Polls in other turns fold into a command once it reports a process.
		(previous.tools !== tools && !sameIds(processIdsOf(previous.tools), processIdsOf(tools)))
	)
		return full();
	const old = previous.items;
	let prefix = 0;
	while (prefix < old.length && old[prefix] === items[prefix]) prefix++;
	// Only an in-place replacement of the final assistant is a known streaming edit.
	if (
		prefix < old.length &&
		(prefix !== old.length - 1 ||
			old[prefix]?.kind !== "assistant" ||
			items[prefix]?.kind !== "assistant" ||
			items[prefix]?.id !== old[prefix]?.id)
	)
		return full();
	// A completion can update an arbitrarily old call. Keep the streaming path free of job scans.
	const jobs = previous.jobs;
	if (items.slice(prefix).some(isJobNotice)) return full();
	if (previous.tools !== tools && items.some(isJobNotice)) {
		const next = linkJobs(items, tools);
		if (next.calls.size !== jobs.calls.size) return full(next);
		for (const [id, completion] of next.calls) {
			const before = jobs.calls.get(id);
			if (before?.notice !== completion.notice || before.id !== completion.id) return full(next);
		}
	}
	const tail = previous.segments.at(-1);
	const changed = prefix !== items.length;
	// The old tail may absorb an assistant or a D55 result, or lose its running status.
	const rebuild = tail?.type === "turn" && (changed || options.running !== previous.options.running);
	const keep = previous.segments.length - Number(rebuild);
	const bounds = previous.bounds.slice(0, keep);
	const segments = previous.segments.slice(0, keep);
	if (previous.tools !== tools) {
		const dirty = changedCalls(previous.tools, tools);
		for (const [i, b] of bounds.entries()) {
			if (!b.roots.some((id) => dirty.has(id))) continue;
			const parts = items.slice(b.start, b.end) as TurnPart[];
			segments[i] = {
				type: "turn",
				turn: buildTurn(parts, b.user, tools, options, jobs, options.running && b.end === items.length),
			};
		}
	}
	const last = bounds.at(-1);
	const suffix = scan(items, tools, options, jobs, last?.end ?? 0, last?.user, bounds);
	return { items, tools, options, jobs, bounds, segments: segments.concat(suffix) };
}

/** One stretch of a turn: from its start (the user message, or the notice that resumed it) to its last message. */
interface Stretch {
	parts: TurnPart[];
	startedAt: number;
	status: Turn["status"];
	last?: AssistantItem;
	lastToolIndex: number;
}

function statusOf(item: AssistantItem): Turn["status"] {
	return item.stopReason === "aborted"
		? "stopped"
		: item.errorMessage || item.stopReason === "error"
			? "failed"
			: "done";
}

/**
 * Cuts a turn into stretches. A notice starts a new one only after a message that really ended (the model
 * stopped and waited); a notice steered in while the model was mid-loop is just a step of the current one.
 */
function stretchesOf(parts: TurnPart[], startedAt: number, running: boolean): Stretch[] {
	const groups: { parts: TurnPart[]; startedAt: number }[] = [{ parts: [], startedAt }];
	let previous: AssistantItem | undefined;
	for (const part of parts) {
		if (part.kind === "assistant") previous = part;
		else if (previous && !previous.streaming && previous.stopReason && previous.stopReason !== "toolUse")
			groups.push({ parts: [], startedAt: part.timestamp });
		groups.at(-1)!.parts.push(part);
	}
	return groups.map((group, i) => {
		const last = group.parts.findLast((part): part is AssistantItem => part.kind === "assistant");
		const isLast = i === groups.length - 1;
		return {
			...group,
			...(last ? { last } : {}),
			status: isLast && running ? "running" : last ? statusOf(last) : "done",
			lastToolIndex: last ? last.blocks.findLastIndex((block) => block.type === "toolCall") : -1,
		};
	});
}

const processIds = new WeakMap<Tools, Set<number>>();

/** Background process ids known to the session; a poll's visibility depends on them, not only on its own tool. */
function processIdsOf(tools: Tools) {
	let ids = processIds.get(tools);
	if (!ids) {
		ids = new Set(Object.values(tools).flatMap((t) => (t.process ? [t.process.id] : [])));
		processIds.set(tools, ids);
	}
	return ids;
}

function sameIds(a: Set<number>, b: Set<number>) {
	return a.size === b.size && [...a].every((id) => b.has(id));
}

const STILL_RUNNING = /^\[still running(?:, [^\]]+)?\]$/;

/** A poll of a process whose own row shows its output: hidden ("linked"); repeated empty nested polls: by id. */
function processPoll(call: CallRef, tools: Tools) {
	const display = call.display;
	if (display.kind !== "process" || display.action !== "poll" || display.processId === undefined) return;
	const tool = tools[call.toolCallId];
	if (!tool || (tool.status !== "done" && tool.status !== "running")) return;
	if (call.name === "job_output") {
		if (tool.status === "running") return;
		const text = tool.output?.trim() ?? "";
		if (text && !STILL_RUNNING.test(text)) return;
	}
	if (processIdsOf(tools).has(display.processId)) return "linked";
	if (tool.parentToolCallId && tool.status === "done" && !tool.output) return display.processId;
}

function buildTurn(
	parts: TurnPart[],
	user: UserItem | undefined,
	tools: Tools,
	options: BuildOptions,
	jobs: JobLinks,
	running: boolean,
): Turn {
	const items = parts.filter((part): part is AssistantItem => part.kind === "assistant");
	const last = items.at(-1)!;
	const status = running ? "running" : statusOf(last);
	const startedAt = items[0]!.todoResume ? items[0]!.timestamp : (user?.timestamp ?? items[0]!.timestamp);
	const stretches = stretchesOf(parts, startedAt, running);
	const entries: TurnEntry[] = [];
	let todo: Turn["todo"] = items[0]!.todoResume ?? user?.todoCarry;
	let task: TodoSnapshot["items"][number] | undefined = todo?.snapshot.items.find(
		(item) => item.status === "in_progress",
	);
	let labelNextGroup = false;
	let steps: Step[] = [];
	/**
	 * The group's key: the assistant block its first step came from. Not the first step's own key: a
	 * script is replaced by its calls once they arrive, and a key that changed then would remount the row.
	 */
	let groupKey = "";
	let blockKey = "";
	/** Groups already cut from the current block (a pinned call amid a script's calls splits it). */
	let blockGroups = 0;
	const push = (step: Step) => {
		if (!steps.length) groupKey = blockGroups ? `${blockKey}#${blockGroups}` : blockKey;
		steps.push(step);
	};
	const flush = () => {
		if (!steps.length) return;
		const label = labelNextGroup && task && steps.some((step) => step.type === "call");
		const group: Group = {
			...(label && { taskTitle: task?.step }),
			key: groupKey,
			steps,
			live: false,
			summary: summarizeGroup(steps, tools, false),
		};
		if (
			group.summary.failed ||
			steps.some((step) => {
				if (step.type === "thought") return false;
				const tool = tools[step.call.toolCallId];
				return tool?.status !== "done" || tool.process?.status === "running" || !!tool.waitingNamespaces?.length;
			})
		)
			group.attention = true;
		entries.push({ type: "group", group });
		if (label) labelNextGroup = false;
		if (groupKey.split("#")[0] === blockKey) blockGroups++;
		steps = [];
	};
	/** Call steps and pinned entries made so far: a script line counts the ones its calls produced. */
	let produced = 0;
	const emptyPolls = new Set<number>();
	const appendCall = (call: CallRef) => {
		const completion = jobs.calls.get(call.toolCallId);
		if (completion && call.display.kind === "shell") call.completion = completion;
		const poll = processPoll(call, tools);
		if (poll === "linked") return;
		if (poll !== undefined) {
			if (emptyPolls.has(poll)) return;
			emptyPolls.add(poll);
		}
		// A resumed script dispatches its calls through `script_wait`, which has no source of its own.
		const resumed = call.display.kind === "script_wait";
		const children = call.display.kind === "script" || resumed ? childToolsOf(tools, call.toolCallId) : [];
		if (children.length) {
			const before = produced;
			for (const child of children)
				appendCall({
					toolCallId: child.toolCallId,
					name: child.name,
					args: child.args,
					display: displayFor(child.name, child.args, child.display),
					source: child.source,
				});
			const count = produced - before;
			const script = tools[call.toolCallId];
			if (!count && !script?.waitingNamespaces?.length) {
				if (script?.status !== "error" && script?.status !== "blocked") return;
				push({ type: "call", key: `call:${call.toolCallId}`, call });
				produced++;
				return;
			}
			// The server being awaited has no nested tool row until it connects.
			if (
				resumed ||
				count > 1 ||
				script?.output !== undefined ||
				script?.imageCount ||
				script?.status === "error" ||
				script?.status === "blocked" ||
				script?.waitingNamespaces?.length
			) {
				push({ type: "script", key: `script:${call.toolCallId}`, call, count });
			}
			return;
		}
		produced++;
		if (options.isPinned(call, tools)) {
			flush();
			entries.push({ type: "pinned", key: `pinned:${call.toolCallId}`, call });
			return;
		}
		push({ type: "call", key: `call:${call.toolCallId}`, call });
	};
	let workMs = 0;
	for (const stretch of stretches) {
		for (const item of stretch.parts) {
			if (item.kind === "notice") {
				const remaining = jobs.notices.get(item);
				if (remaining === null) continue;
				flush();
				entries.push({ type: "notice", key: `notice:${item.id}`, item: remaining ?? item });
				continue;
			}
			for (let blockIndex = 0; blockIndex < item.blocks.length; blockIndex++) {
				const block = item.blocks[blockIndex];
				if (!block) continue;
				if (block.type === "thinking" && (block.redacted || !block.text.trim())) continue;
				if (block.type === "text" && !block.text.trim()) continue;
				const key = `${item.id}:${blockIndex}`;
				if (key !== blockKey) {
					blockKey = key;
					blockGroups = 0;
				}
				const streaming = item.streaming && blockIndex === item.blocks.length - 1;
				if (block.type === "text") {
					flush();
					const trailing = item === stretch.last && blockIndex > stretch.lastToolIndex;
					entries.push({
						type: "reply",
						key,
						text: block.text,
						streaming,
						// Each stretch that ended keeps its answer in view: the user may have read it already (D55).
						trailing,
						final: stretch.status === "done" && trailing,
					});
				} else if (block.type === "thinking") {
					push({ type: "thought", key, text: block.text, streaming });
				} else {
					const tool = tools[block.toolCallId];
					if (tool?.todo) {
						const next = tool.todo.items.find((item) => item.status === "in_progress");
						if (task?.id !== next?.id || task?.step !== next?.step) {
							flush();
							task = next;
							labelNextGroup = !!task;
						}
						todo = { callId: block.toolCallId, snapshot: tool.todo };
						continue;
					}
					// Avoid a transient process row that disappears when the card receives its snapshot.
					if (tool?.name === "edit_tasks" && tool.status === "done") continue;
					if (
						running &&
						(block.name === "edit_tasks" || block.name === "update_plan") &&
						(!tool || tool.status === "pending" || tool.status === "running")
					)
						continue;
					appendCall({
						toolCallId: block.toolCallId,
						name: block.name,
						args: tool?.args ?? block.args,
						argsText: block.argsText,
						display: displayFor(block.name, tool?.args ?? block.args, block.display ?? tool?.display, block.argsText),
						source: block.source ?? tool?.source,
					});
				}
			}
		}
		if (stretch.status === "running") continue;
		flush();
		const ms = stretch.last?.completedAt !== undefined ? Math.max(0, stretch.last.completedAt - stretch.startedAt) : 0;
		workMs += ms;
	}
	flush();
	const lastEntry = entries.at(-1);
	if (lastEntry?.type === "group" && running) {
		const lastGroup = lastEntry;
		lastGroup.group.live = true;
		lastGroup.group.summary = summarizeGroup(lastGroup.group.steps, tools, true);
	}
	let endedAt: number | undefined;
	let tokens = 0;
	let ms = 0;
	for (const item of items)
		if (item.generationMs && item.generationMs > 0 && item.usage) {
			tokens += item.usage.output;
			ms += item.generationMs;
		}
	if (status !== "running") endedAt = last.completedAt;
	return {
		id: items[0]!.id,
		...(todo && { todo }),
		...(user ? { user } : {}),
		items,
		entries,
		status,
		...(status === "failed" ? { errorMessage: last.errorMessage ?? last.stopReason } : {}),
		startedAt,
		...(endedAt === undefined ? {} : { endedAt }),
		...(ms > 0 && tokens > 0 ? { tokensPerSecond: (tokens / ms) * 1000 } : {}),
		...(workMs > 0 ? { workMs } : {}),
		liveStartedAt: stretches.at(-1)!.startedAt,
	};
}

function summarizeGroup(steps: readonly Step[], tools: Tools, live: boolean): Group["summary"] {
	const calls = steps
		.filter((step): step is Extract<Step, { type: "call" }> => step.type === "call")
		.map((step) => step.call);
	const failed = steps.filter((step) => {
		if (step.type === "thought") return false;
		const { call } = step;
		const tool = tools[call.toolCallId];
		return tool?.process?.status === "failed" || ["error", "blocked"].includes(tool?.status ?? "");
	}).length;
	const running = calls.filter((call) => !call.completion && tools[call.toolCallId]?.status === "running").at(-1);
	const pending = calls
		.filter((call) => !call.completion && (!tools[call.toolCallId] || tools[call.toolCallId]?.status === "pending"))
		.at(-1);
	const tail = steps.at(-1);
	// A script still running may yet be replaced by the calls it makes: counting it would name it, then them.
	const counted = calls.filter((call) => {
		const tool = tools[call.toolCallId];
		// Commands which exited with an error did run. Rejected commands and failed edits did not take effect.
		if (tool?.status === "blocked") return false;
		if (call.display.kind === "shell") return true;
		if (tool?.status === "error" || tool?.process?.status === "failed") return false;
		if (call.display.kind === "script" || call.display.kind === "file_change") return tool?.status === "done";
		return true;
	});
	return {
		counts: summarizeCalls(counted),
		failed,
		...(live && (running || pending)
			? { active: { type: "call" as const, call: running ?? pending! } }
			: live && tail?.type === "thought" && tail.streaming
				? { active: { type: "thinking" as const, title: thoughtTitle(tail.text) } }
				: {}),
	};
}

/** Extracts the last bold heading from a thought. */
export function thoughtTitle(text: string): string | undefined {
	const title = [...text.matchAll(/^\s*\*\*(.+?)\*\*\s*$/gm)].at(-1)?.[1]?.trim();
	return title || undefined;
}

/** Maps a display description to its summary category. */
export function categoryOf(display: ToolDisplay): ToolCategory {
	switch (display.kind) {
		case "file_read":
			return "read";
		case "search":
			return display.mode === "list" ? "list" : "search";
		case "shell":
			return "command";
		case "file_change":
			return "edit";
		case "process":
			return "process";
		default:
			return "other";
	}
}

/**
 * Counts calls by category, in the order each category first appeared. Not ranked by count: a live group's
 * title would reorder its words as counts change (docs/transcript-redesign.md).
 */
export function summarizeCalls(calls: readonly CallRef[]): CategoryCount[] {
	const counts = new Map<string, CategoryCount>();
	const paths = new Map<string, Set<string>>();
	for (const call of calls) {
		const category = mediaKind(call.source, call.name) === "web_search" ? "web_search" : categoryOf(call.display);
		// Process actions read differently (check output, send input, stop): count each on its own.
		const title =
			category === "other"
				? call.display.title || call.name
				: call.display.kind === "process"
					? call.display.action
					: undefined;
		const key = title === undefined ? category : `other:${title}`;
		let count = 1;
		const files =
			call.display.kind === "file_change"
				? call.display.files.map((file) => file.path)
				: call.display.kind === "file_read"
					? [call.display.path]
					: [];
		if (files.length) {
			const seen = paths.get(key) ?? new Set<string>();
			const before = seen.size;
			for (const file of files) if (file) seen.add(file);
			paths.set(key, seen);
			count = seen.size - before;
			if (!count) continue;
		}
		const old = counts.get(key);
		if (old) old.count += count;
		else counts.set(key, { category, ...(title ? { title } : {}), count });
	}
	return [...counts.values()];
}

/** Returns every call represented in a turn, including pinned entries. */
export function turnCalls(turn: Turn): CallRef[] {
	return turn.entries.flatMap((entry) =>
		entry.type === "pinned"
			? [entry.call]
			: entry.type === "group"
				? entry.group.steps.flatMap((step) => (step.type === "call" ? [step.call] : []))
				: [],
	);
}

/** Ids of a turn's calls, the calls they made, and the scripts that made them. */
function turnToolIds(turn: Turn, tools: Tools): string[] {
	const visited = new Set<string>();
	const visit = (id: string) => {
		if (visited.has(id)) return;
		visited.add(id);
		for (const child of childToolsOf(tools, id)) visit(child.toolCallId);
	};
	const calls = turnCalls(turn);
	for (const call of calls) visit(call.toolCallId);
	for (const call of calls) {
		let parentId = tools[call.toolCallId]?.parentToolCallId;
		while (parentId) {
			visit(parentId);
			parentId = tools[parentId]?.parentToolCallId;
		}
	}
	return [...visited];
}

/** Combined diffs, reused while their parts are the same objects so memoized rows keep their props. */
const combined = new WeakMap<TurnDiff, { parts: TurnDiff[]; diff: TurnDiff }>();

/**
 * The backend's net diff for a turn: the ones whose calls all belong to the turn, if together they cover every
 * call in it with a diff. Undefined for older backends and sessions, or when the two disagree about where the
 * turn ends. The backend cuts its diffs at every notice, so a turn that subagent results continued (D55) has
 * several: they are joined, a file changed in more than one keeping each one's diff in order.
 */
export function turnDiffFor(
	turn: Turn,
	tools: Tools,
	turnDiffs: Record<string, TurnDiff> | undefined,
): TurnDiff | undefined {
	if (!turnDiffs) return undefined;
	const ids = new Set(turnToolIds(turn, tools));
	const parts = Object.values(turnDiffs).filter(
		(diff) => diff.toolCallIds.length > 0 && diff.toolCallIds.every((id) => ids.has(id)),
	);
	if (!parts.length) return undefined;
	const covered = new Set(parts.flatMap((diff) => diff.toolCallIds));
	if (![...ids].every((id) => covered.has(id) || !tools[id]?.diffs?.length)) return undefined;
	if (parts.length === 1) return parts[0];
	const order = new Map(turnCalls(turn).map((call, i) => [call.toolCallId, i]));
	const position = (diff: TurnDiff) =>
		Math.min(...diff.toolCallIds.map((id) => order.get(id) ?? Number.POSITIVE_INFINITY));
	parts.sort((a, b) => position(a) - position(b));
	const cached = combined.get(parts[0]!);
	if (cached && cached.parts.length === parts.length && cached.parts.every((part, i) => part === parts[i]))
		return cached.diff;
	const files = new Map<string, { path: string; diffs: (string | undefined)[] }>();
	for (const part of parts)
		for (const file of part.files) {
			const found = files.get(file.path);
			if (found) found.diffs.push(file.diff);
			else files.set(file.path, { path: file.path, diffs: [file.diff] });
		}
	const diff: TurnDiff = {
		id: parts[0]!.id,
		toolCallIds: parts.flatMap((part) => part.toolCallIds),
		files: [...files.values()].map(({ path, diffs }) =>
			diffs.every((d) => d !== undefined) ? { path, diff: diffs.join("\n") } : { path },
		),
	};
	combined.set(parts[0]!, { parts, diff });
	return diff;
}

export interface TurnChange extends FileDiff {
	/** All contributing calls must be undoable edits. Never undo just part of a mixed file. */
	editIds?: string[];
	parts?: FileDiff[];
	combined?: boolean;
}

/** One row per file. Keep individual edits separate for comments on repeated line numbers. */
export function turnChanges(turn: Turn, tools: Tools, net?: TurnDiff, cwd?: string): TurnChange[] {
	const byPath = new Map<string, FileDiff[]>();
	const written = new Set<string>();
	for (const id of turnToolIds(turn, tools)) {
		const tool = tools[id];
		if (tool?.status !== "done" || (tool.name !== "edit" && tool.name !== "write" && tool.name !== "apply_patch"))
			continue;
		for (const diff of tool.diffs ?? []) {
			const key = net ? diff.path : resolveFilePaths(diff.path, cwd).absolutePath;
			if (tool.name === "write" || (tool.name === "apply_patch" && !diff.undoId)) written.add(key);
			const list = byPath.get(key) ?? [];
			list.push(tool.name === "write" ? { path: diff.path, diff: diff.diff } : diff);
			byPath.set(key, list);
		}
	}
	if (net)
		return net.files.flatMap((file) => {
			const diff =
				file.diff ??
				byPath
					.get(file.path)
					?.map((d) => d.diff)
					.join("\n");
			return diff ? [{ path: file.path, diff }] : [];
		});
	return [...byPath].map(([key, diffs]) => {
		const combined = written.has(key) ? undefined : combineReplacements(diffs);
		return {
			path: diffs[0]!.path,
			diff: combined ?? diffs.map((d) => d.diff).join("\n"),
			...(combined ? { combined: true } : {}),
			...(diffs.every((d) => d.undoId) ? { editIds: diffs.map((d) => d.undoId!) } : {}),
			...(diffs.every((d) => d.undone) ? { undone: true } : {}),
			...(diffs.length > 1 ? { parts: diffs } : {}),
		};
	});
}

/** Reuse the transcript's turn boundaries, including completed tool calls before a stop or failure. */
export function reviewHistory(
	session: Pick<SessionState, "items" | "tools" | "turnDiffs" | "cwd" | "status" | "history">,
) {
	let number = session.history?.remaining ?? 0;
	const { items, tools, turnDiffs, cwd, status } = session;
	return buildSegments(items, tools, { running: status === "running", isPinned: () => false })
		.flatMap((segment) => {
			if (segment.type !== "turn") return [];
			number++;
			const { turn } = segment;
			if (turn.status === "running") return [];
			const files = turnChanges(turn, tools, turnDiffFor(turn, tools, turnDiffs), cwd);
			return files.length
				? [{ key: `turn:${turn.id}`, number, prompt: turn.user?.text.trim().split("\n")[0]?.slice(0, 100), files }]
				: [];
		})
		.reverse();
}
