import type { TranscriptItem } from "@argonium/shared";
import { childToolsOf } from "@/tools/registry";
import type { NoticeItem, Tools } from "./types";

export interface JobResult {
	id: string;
	status: "completed" | "failed" | "stopped" | "interrupted" | "notStarted" | "restarted";
	seconds?: number;
	code?: string;
	reason?: string;
}

// Only parse the header supplied by the gateway. Output may itself contain convincing headers.
export function jobResult(title: string): JobResult | undefined {
	const restart = /^\[background job ([\da-f]{6}) was stopped: the gateway restarted\]$/.exec(title);
	if (restart?.[1]) return { id: restart[1], status: "restarted" };
	const match = /^\[background job ([\da-f]{6}) ended after (\d+)s\] \[(.+)\]$/.exec(title);
	if (!match?.[1] || !match[3]) return;
	const job = { id: match[1], seconds: Number(match[2]) };
	const reason = match[3];
	const code = /^exit code: (-?\d+)$/.exec(reason)?.[1];
	if (code) return { ...job, code, status: code === "0" ? "completed" : "failed" };
	if (reason.startsWith("stopped by ")) return { ...job, status: "stopped", reason };
	if (reason.startsWith("ended by signal ")) return { ...job, status: "interrupted", reason };
	if (reason.startsWith("could not start: ")) return { ...job, status: "notStarted", reason };
}

export interface Completion extends JobResult {
	notice: NoticeItem;
	text?: string;
}

export interface JobLinks {
	calls: Map<string, Completion>;
	/** null means every result has a home. Retain the original item for timing and turn boundaries. */
	notices: Map<NoticeItem, NoticeItem | null>;
}

export function jobParts(item: NoticeItem) {
	return [
		{ title: item.title, text: item.text, toolCallId: item.shell?.toolCallId },
		...(item.shell?.additional ?? []),
	];
}

export function isJobNotice(item: TranscriptItem): item is NoticeItem {
	return (
		item.kind === "notice" && item.variant === "info" && (!!item.shell || item.title.startsWith("[background job "))
	);
}

/** Join only to a visible, earlier launch. A stale id, hidden history page or missing parent must leave a readable row. */
export function linkJobs(items: readonly TranscriptItem[], tools: Tools): JobLinks {
	const calls = new Map<string, Completion>();
	const notices = new Map<NoticeItem, NoticeItem | null>();
	const end = items.findLastIndex(isJobNotice);
	if (end < 0) return { calls, notices };
	const visible = new Set<string>();
	const processes = new Map<number, string | undefined>();
	const collect = (id: string, kind = tools[id]?.display?.kind) => {
		if (kind === "script" || kind === "script_wait") {
			for (const child of childToolsOf(tools, id)) collect(child.toolCallId);
		} else if (kind === "shell") {
			visible.add(id);
			const process = tools[id]?.process;
			if (process) processes.set(process.id, processes.has(process.id) ? undefined : id);
		}
	};
	for (let i = 0; i <= end; i++) {
		const item = items[i]!;
		if (item.kind === "assistant") {
			for (const block of item.blocks) if (block.type === "toolCall") collect(block.toolCallId, block.display?.kind);
		}
		if (!isJobNotice(item)) continue;
		const parts = jobParts(item);
		const rest = parts.filter((part) => {
			const result = jobResult(part.title);
			// Failures and interruptions deserve a visible row even if the launch is far above.
			if (result?.status !== "completed") return true;
			const processId = Number.parseInt(result.id, 16);
			const id = part.toolCallId ?? processes.get(processId);
			if (!id || !visible.has(id) || calls.has(id)) return true;
			const process = tools[id]?.process;
			if (
				process &&
				(process.id !== processId ||
					(!part.toolCallId && process.startedAt + (process.durationMs ?? 0) > item.timestamp) ||
					process.status !== "exited" ||
					(process.exitCode !== undefined && process.exitCode !== 0))
			)
				return true;
			// Legacy links require independent evidence from a completed process, not text from tool output.
			if (!part.toolCallId && !process) return true;
			calls.set(id, { ...result, notice: item, text: part.text });
			return false;
		});
		if (rest.length === parts.length) continue;
		const [first, ...additional] = rest;
		notices.set(
			item,
			first
				? {
						...item,
						title: first.title,
						text: first.text,
						shell: { ...item.shell, toolCallId: first.toolCallId, additional },
					}
				: null,
		);
	}
	return { calls, notices };
}
