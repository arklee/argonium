import { applySessionEvent, createEmptySessionState, type SessionEvent, type SessionState } from "@argonium/shared";
import { basename, type Thread } from "./thread";

const example = [
	"这段代码用 **统一的格式** 比较搜索词，列表里保留用户最后输入的写法。",
	"```typescript",
	"function add(history: string[], raw: string) {",
	"  const word = raw.trim();",
	"  if (!word) return history;",
	"  const key = word.toLowerCase();",
	"  const rest = history.filter(",
	"    x => x.trim().toLowerCase() !== key",
	"  );",
	"  return [word, ...rest].slice(0, 5);",
	"}",
	"```",
].join("\n");

function seed(id: string, name: string, project: string, question: string, reply: string): SessionState {
	const session = createEmptySessionState({ sessionId: id, cwd: `/demo/${project}` });
	return {
		...session,
		name,
		items: !question
			? []
			: [
					{ kind: "user", id: "u", timestamp: 1, text: question, imageCount: 0 },
					{ kind: "assistant", id: "a", timestamp: 2, blocks: [{ type: "text", text: reply }], streaming: false },
				],
	};
}

// Local events exercise the same reducer as the Gateway. No requests, tools or model calls.
export class Demo {
	private sessions = new Map([
		[
			"search",
			seed(
				"search",
				"最近搜索去重",
				"Atlas",
				"最近搜索里 Paris 和 paris 会重复出现。帮我修一下，顺便补上测试。",
				"修好了。现在搜索词会**忽略大小写和首尾空格**，只保留最近一次输入的写法。\n\n比如先搜 `Paris`，再搜 `paris`，列表里就只会留下 `paris`。\n\n**3 项测试全部通过**，包括重复搜索、空格和历史条数上限。",
			),
		],
		[
			"notes",
			seed(
				"notes",
				"导出笔记",
				"Notebook",
				"导出的笔记能保留任务列表吗？",
				"可以。导出为 **Markdown** 时会保留每个任务的勾选状态。",
			),
		],
		["code", seed("code", "搜索代码示例", "Atlas", "看看去重的代码。", example)],
	]);
	private timers = new Map<string, ReturnType<typeof setTimeout>>();
	readonly drafts = new Map<string, string>();
	private next = 1;
	onChange = () => {};
	get(id: string) {
		return this.sessions.get(id);
	}
	list(): Thread[] {
		return Array.from(this.sessions.values(), (s) => ({
			id: s.sessionId,
			title: s.name || "新对话",
			project: basename(s.cwd),
			waiting: s.pendingInteractions.length > 0,
			running: s.status === "running",
		}));
	}
	create() {
		const id = String(this.next++);
		this.sessions = new Map([[id, seed(id, "", "Atlas", "", "")], ...this.sessions]);
		return id;
	}
	private event(id: string, event: SessionEvent) {
		this.sessions.set(id, applySessionEvent(this.get(id)!, event));
		this.onChange();
	}
	private delay(id: string, ms: number, run: () => void) {
		this.timers.set(
			id,
			setTimeout(() => {
				this.timers.delete(id);
				run();
			}, ms),
		);
	}
	send(id: string, text: string) {
		const session = this.get(id)!;
		if (session.status === "running") return;
		if (!session.name) this.sessions.set(id, { ...session, name: text.slice(0, 16) });
		const toolCallId = `read${this.next++}`;
		this.event(id, {
			type: "item_added",
			item: { id: `u${this.next++}`, kind: "user", text, timestamp: Date.now(), imageCount: 0 },
		});
		this.event(id, { type: "run_started" });
		this.event(id, {
			type: "tool_started",
			toolCallId,
			name: "read",
			args: {},
			display: { kind: "file_read", title: "读取", path: "src/history.ts" },
		});
		this.delay(id, 1000, () => {
			this.event(id, { type: "tool_ended", toolCallId, isError: false, output: "", imageCount: 0 });
			if (/测试|test/i.test(text)) {
				this.event(id, {
					type: "interaction_requested",
					interaction: {
						id: `p${this.next++}`,
						createdAt: Date.now(),
						kind: "tool_approval",
						toolCallId: `test${this.next++}`,
						toolName: "bash",
						args: { command: "bun test src/history.test.ts" },
						onceOnly: true,
						display: { kind: "shell", title: "运行测试", command: "bun test src/history.test.ts" },
					},
				});
			} else
				this.stream(
					id,
					/代码|函数|code/i.test(text)
						? example
						: "这是**本地演示**，没有把消息发给模型。\n\n- 发「看代码」试试只读预览。\n- 发「跑测试」体验一次命令确认。\n\n从会话列表选择「连接电脑」，就能继续真实对话。",
				);
		});
	}
	respond(id: string, requestId: string, allow: boolean) {
		if (this.get(id)?.pendingInteractions[0]?.id !== requestId) return;
		this.event(id, { type: "interaction_resolved", interactionId: requestId });
		if (!allow) return this.stream(id, "已取消，没有运行测试。");
		const toolCallId = `run${this.next++}`;
		this.event(id, {
			type: "tool_started",
			toolCallId,
			name: "bash",
			args: {},
			display: { kind: "shell", title: "运行测试", command: "bun test src/history.test.ts" },
		});
		this.delay(id, 1200, () => {
			this.event(id, { type: "tool_ended", toolCallId, isError: false, output: "", imageCount: 0 });
			this.stream(
				id,
				"**3 项回归测试全部通过。**\n\n- 大小写不同的搜索词不会重复\n- 首尾空格不影响匹配\n- 最近搜索最多保留 5 条",
			);
		});
	}
	private stream(id: string, text: string) {
		const itemId = `a${this.next++}`;
		this.event(id, {
			type: "item_added",
			item: { kind: "assistant", id: itemId, blocks: [], streaming: true, timestamp: Date.now() },
		});
		const chunks = Array.from(text);
		const tick = () => {
			this.event(id, {
				type: "assistant_delta",
				itemId,
				contentIndex: 0,
				blockType: "text",
				delta: chunks.splice(0, 3).join(""),
			});
			if (chunks.length) this.delay(id, 60, tick);
			else this.event(id, { type: "run_settled", aborted: false });
		};
		tick();
	}
	stop(id: string) {
		clearTimeout(this.timers.get(id));
		this.timers.delete(id);
		for (const request of this.get(id)!.pendingInteractions) {
			this.event(id, { type: "interaction_resolved", interactionId: request.id });
		}
		this.event(id, { type: "run_settled", aborted: true });
		this.event(id, {
			type: "item_added",
			item: { kind: "notice", variant: "error", id: `n${this.next++}`, timestamp: Date.now(), title: "已停止" },
		});
	}
	dispose() {
		this.drafts.clear();
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.timers.clear();
	}
}
