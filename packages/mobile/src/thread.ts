import {
	type Interaction,
	type SessionState,
	type TodoSnapshot,
	type ToolDisplay,
	todoProgress,
} from "@argonium/shared";

const steps = { pending: "待办", in_progress: "进行中", completed: "已完成", skipped: "已跳过", failed: "失败" };

export function todoWindow(items: TodoSnapshot["items"], live: boolean, all: boolean) {
	const counts = todoProgress(items);
	const active = items.findIndex((item) => item.status === "in_progress");
	const pending = items.findIndex((item) => item.status === "pending");
	const focus = active >= 0 ? active : pending >= 0 ? pending : items.findIndex((item) => item.status === "failed");
	const size = 3;
	const start = all ? 0 : Math.max(0, Math.min(focus < 0 ? items.length : focus - 1, items.length - size));
	const visible = items.slice(start, all ? undefined : start + size);
	const failed = items[focus]?.status === "failed";
	const prefix = failed ? "失败" : !live ? "未完成" : active >= 0 ? "进行中" : "下一项";
	const finished = counts.skipped ? `已跳过 ${counts.skipped} 项` : "全部完成";
	const summary = counts.finished ? finished : `${prefix} · ${items[focus]?.step}`;
	return {
		...counts,
		summary: counts.failed && !failed ? `${counts.failed} 项失败 · ${summary}` : summary,
		overflow: items.length > size,
		rows: visible.map(({ step, status, description }, i) => ({
			number: start + i + 1,
			step,
			description,
			completed: status === "completed",
			highlight: live && !failed && start + i === focus,
			label: !live && status === "in_progress" ? "未完成" : steps[status],
		})),
	};
}

function readTodo(value: unknown) {
	const todo = value as (TodoSnapshot & { callId?: string }) | undefined;
	if (
		Array.isArray(todo?.items) &&
		(todo.explanation === undefined || typeof todo.explanation === "string") &&
		todo.items.every(
			(item) =>
				typeof item?.step === "string" &&
				item.step.trim() &&
				(item.description === undefined || typeof item.description === "string") &&
				Object.keys(steps).includes(item.status),
		)
	)
		return todo;
}

export type Message =
	| { id: string; role: "todo"; todo: TodoSnapshot; live: boolean; defaultExpanded: boolean }
	| { id: string; role: "user" | "assistant" | "error"; text: string }
	| { id: string; role: "change"; path: string; text: string };
export type Thread = { id: string; title: string; project: string; waiting?: boolean; running?: boolean };
export const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;

export function sections(threads: Thread[], query: string) {
	const search = query.trim().toLowerCase();
	const waiting: Thread[] = [];
	const running: Thread[] = [];
	const recent: Thread[] = [];
	for (const thread of threads) {
		if (search && ![thread.title, thread.project].some((value) => value.toLowerCase().includes(search))) continue;
		if (thread.waiting) waiting.push(thread);
		else if (thread.running) running.push(thread);
		else recent.push(thread);
	}
	return [
		{ title: "等你确认", data: waiting },
		{ title: "进行中", data: running },
		{ title: "最近", data: recent },
	].filter((section) => section.data.length);
}

// A tool call ends a provisional answer. Keep only the text after the last call,
// including consecutive text-only items. Never copy tool output or reasoning into the chat.
export function messages(
	state: Pick<SessionState, "items" | "lastRunOutcome"> &
		Partial<Pick<SessionState, "tools" | "extensionStates" | "status">>,
) {
	const rows: Message[] = [];
	const current = readTodo(state.extensionStates?.["builtin:todo"]);
	let currentId = current?.callId;
	if (current && !currentId) {
		// Old recordings only stored extension state for the last successful plan update.
		for (const item of state.items) {
			if (item.kind !== "assistant") continue;
			for (const block of item.blocks) {
				if (block.type !== "toolCall" || block.name !== "update_plan") continue;
				if ((state.tools?.[block.toolCallId]?.status ?? "done") === "done") currentId = block.toolCallId;
			}
		}
	}
	type Plan = { callId: string; snapshot: TodoSnapshot };
	const plans = new Map<string, Plan>();
	const changes = new Map<string, Message[]>();
	for (const tool of Object.values(state.tools ?? {})) {
		const id = tool.parentToolCallId ?? tool.toolCallId;
		const snapshot = current?.callId === tool.toolCallId ? current : tool.status === "done" && tool.todo;
		if (snapshot) plans.set(id, { callId: tool.toolCallId, snapshot });
		if (tool.status !== "done" || !tool.diffs?.length) continue;
		const files = changes.get(id) ?? [];
		for (const { path, diff, undone } of tool.diffs) {
			if (!undone && diff) files.push({ id: `diff:${id}:${files.length}`, role: "change", path, text: diff });
		}
		changes.set(id, files);
	}
	let answer: Extract<Message, { text: string }> | undefined;
	let turn = "initial";
	let todo: Plan | undefined;
	function finishTurn(latest = false) {
		const snapshot = todo?.snapshot;
		todo = undefined;
		if (!snapshot?.items.length) return;
		let index = rows.length;
		while (rows[index - 1]?.role === "error") index--;
		const live = latest && state.status === "running" && index === rows.length;
		if (rows[index - 1]?.role === "assistant") index--;
		const id = `todo:${turn}:${live ? "active" : "history"}`;
		rows.splice(index, 0, { id, role: "todo", todo: snapshot, live, defaultExpanded: live });
	}
	for (const item of state.items) {
		if (item.kind === "user") {
			const carry = item.todoCarry;
			const snapshot = carry && readTodo(current?.callId === carry.callId ? current : carry.snapshot);
			if (
				carry &&
				snapshot &&
				todo &&
				(todo.callId === carry.callId ||
					(snapshot.listId && todo.snapshot.listId === snapshot.listId && todo.snapshot.runId === snapshot.runId))
			) {
				todo = undefined;
			}
			finishTurn();
			if (carry && snapshot) todo = { callId: carry.callId, snapshot };
			turn = item.id;
			answer = undefined;
			rows.push({ id: item.id, role: "user", text: item.text || (item.imageCount ? "图片消息" : "") });
		} else if (item.kind === "notice") {
			if (item.variant === "error") {
				rows.push({ id: item.id, role: "error", text: item.title });
				answer = undefined;
			}
		} else {
			if (item.todoResume) {
				finishTurn();
				turn = item.id;
				answer = undefined;
				todo = item.todoResume;
			}
			let text = "";
			for (const block of item.blocks) {
				if (block.type === "toolCall") {
					if (answer) rows.pop();
					answer = undefined;
					text = "";
					const callId = block.toolCallId;
					const plan = current && currentId === callId ? { callId, snapshot: current } : plans.get(callId);
					if (plan) todo = readTodo(plan.snapshot) ? plan : undefined;
					const files = changes.get(block.toolCallId);
					if (files) rows.push(...files);
				} else if (block.type === "text") text += block.text;
			}
			if (text.trim()) {
				if (answer) answer.text += `\n\n${text}`;
				else {
					answer = { id: item.id, role: "assistant", text };
					rows.push(answer);
				}
			}
			if (item.stopReason === "error" || item.stopReason === "aborted") {
				rows.push({
					id: `${item.id}-end`,
					role: "error",
					text: item.stopReason === "aborted" ? "已停止" : "本次回复未完成",
				});
				answer = undefined;
			}
		}
	}
	if (state.lastRunOutcome === "error" && rows.at(-1)?.role !== "error") {
		rows.push({ id: "last-run-error", role: "error", text: "本次回复未完成" });
		answer = undefined;
	}
	finishTurn(true);
	return rows;
}

function activity(display?: ToolDisplay) {
	switch (display?.kind) {
		case "file_read":
			return `正在阅读 ${basename(display.path)}`;
		case "file_change":
			return "正在修改文件";
		case "search":
			return "正在查找相关内容";
		case "shell":
			return /\b(test|vitest|jest|pytest)\b/i.test(display.command) ? "正在运行测试" : "正在执行命令";
		case "agent":
		case "subagent":
			return "正在分配任务";
		default:
			return "正在处理";
	}
}

export function progress(session: SessionState) {
	if (session.pendingInteractions.length) return "等待确认";
	if (session.status !== "running") return undefined;
	if (session.retry) return "正在重试";
	if (session.compacting) return "正在整理上下文";
	const active = Object.values(session.tools)
		.reverse()
		.find((t) => t.status === "running");
	if (active) return activity(active.display);
	const last = session.items.at(-1);
	if (last?.kind === "assistant" && last.streaming && last.blocks.at(-1)?.type === "text") return "正在回复";
	return "正在思考";
}

// Only a fully displayed ordinary shell request can be accepted on the phone.
export function commandFor(request: Interaction) {
	if (
		request.kind !== "tool_approval" ||
		request.unsandboxed ||
		request.requestedMode ||
		request.subagent ||
		request.diffs?.length
	)
		return;
	const args = request.args as Record<string, unknown> | null;
	const display = request.display;
	if (
		display?.kind !== "shell" ||
		!display.command.trim() ||
		display.command.length > 120 ||
		/[^ -~]/.test(display.command) ||
		args?.command !== display.command ||
		Object.keys(args).some((key) => !["command", "description", "timeout"].includes(key)) ||
		display.streamArg ||
		display.background ||
		request.toolName !== "bash"
	)
		return;
	return display;
}

type Block =
	| { kind: "code"; language: string; text: string; closed: boolean }
	| { kind: "heading" | "body" | "bullet"; text: string };

export function blocks(source: string) {
	const result: Block[] = [];
	let code: string[] | undefined;
	let language = "";
	for (const line of source.replace(/\r\n/g, "\n").split("\n")) {
		if (code) {
			if (/^\s*```\s*$/.test(line)) {
				result.push({ kind: "code", text: code.join("\n"), language, closed: true });
				code = undefined;
			} else code.push(line);
			continue;
		}
		if (/^\s*```/.test(line)) {
			language = line.trim().slice(3).trim();
			code = [];
		} else if (/^#{1,6}\s+/.test(line)) result.push({ kind: "heading", text: line.replace(/^#+\s+/, "") });
		else if (/^\s*[-*+]\s+/.test(line)) result.push({ kind: "bullet", text: line.replace(/^\s*[-*+]\s+/, "") });
		else if (line.trim()) result.push({ kind: "body", text: line });
	}
	if (code) result.push({ kind: "code", text: code.join("\n"), language, closed: false });
	return result;
}
