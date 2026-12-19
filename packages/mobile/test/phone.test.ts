import type { Interaction } from "@argonium/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Demo } from "../src/demo";
import { address } from "../src/remote";
import { blocks, commandFor, messages, progress } from "../src/thread";

describe("phone transcript", () => {
	it("keeps the answer after the last tool and never surfaces reasoning, arguments or raw logs", () => {
		const demo = new Demo();
		const state = demo.get("notes")!;
		const assistant = { kind: "assistant", timestamp: 3, streaming: false } as const;
		const rows = messages({
			items: [
				...state.items,
				{ kind: "user", id: "u2", timestamp: 3, text: "继续", imageCount: 0 },
				{ ...assistant, id: "a2", blocks: [{ type: "text", text: "我先看看。" }] },
				{
					...assistant,
					id: "a3",
					blocks: [
						{ type: "thinking", text: "private" },
						{ type: "text", text: "准备执行" },
						{ type: "toolCall", name: "bash", toolCallId: "t", args: { command: "private command" } },
						{ type: "text", text: "完成。" },
					],
				},
				{ ...assistant, id: "a4", blocks: [{ type: "text", text: "全部通过。" }] },
			],
		});
		expect(rows).toEqual([
			...messages(state),
			{ id: "u2", role: "user", text: "继续" },
			{ id: "a3", role: "assistant", text: "完成。\n\n全部通过。" },
		]);
	});

	it("keeps a growing code block together until the closing fence", () => {
		const source = "# 结果\r\n- 完成\r\n```ts\r\n  const x = 1;\r\n- inside";
		const code = { kind: "code", text: "  const x = 1;\n- inside", language: "ts" };
		expect(blocks(source)).toEqual([
			{ kind: "heading", text: "结果" },
			{ kind: "bullet", text: "完成" },
			{ ...code, closed: false },
		]);
		expect(blocks(`${source}\n\`\`\`\n结尾`).slice(-2)).toEqual([
			{ ...code, closed: true },
			{ kind: "body", text: "结尾" },
		]);
	});

	it("reports a failed turn even when the server emitted no assistant text", () => {
		expect(messages({ items: [], lastRunOutcome: "error" })).toMatchObject([{ role: "error" }]);
	});
});

describe("local conversation", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("follows the live reducer through activity, approval, streaming and completion", () => {
		vi.useFakeTimers();
		const demo = new Demo();
		const id = demo.create();
		const get = () => demo.get(id)!;
		demo.send(id, "运行测试");
		expect(progress(get())).toBe("正在阅读 history.ts");
		vi.advanceTimersByTime(1000);
		const request = get().pendingInteractions[0]!;
		expect(commandFor(request)?.command).toBe("bun test src/history.test.ts");
		expect(progress(get())).toBe("等待确认");
		expect(demo.list()[0]?.waiting).toBe(true);
		demo.respond(id, "stale-request", true);
		expect(get().pendingInteractions).toHaveLength(1);
		demo.respond(id, request.id, true);
		expect(progress(get())).toBe("正在运行测试");
		vi.advanceTimersByTime(1200);
		expect(progress(get())).toBe("正在回复");
		const partial = messages(get())[1]!.text;
		vi.runAllTimers();
		const rows = messages(get());
		expect(rows).toHaveLength(2);
		expect(rows[1]?.text.startsWith(partial)).toBe(true);
		expect(rows[1]?.text).toContain("全部通过");
		expect(get().status).toBe("idle");
		expect(progress(get())).toBeUndefined();
	});

	it("rejects once, ignores duplicate decisions and keeps the next conversation independent", () => {
		vi.useFakeTimers();
		const demo = new Demo();
		demo.send("search", "跑测试");
		vi.advanceTimersByTime(1000);
		const request = demo.get("search")!.pendingInteractions[0]!;
		demo.respond("search", request.id, false);
		demo.respond("search", request.id, true);
		const other = demo.create();
		demo.send(other, "看代码");
		vi.advanceTimersByTime(1500);
		demo.stop(other);
		const stopped = demo.get(other)!;
		vi.runAllTimers();
		expect(messages(demo.get("search")!).at(-1)?.text).toContain("已取消");
		expect(demo.get(other)).toBe(stopped);
		expect(messages(stopped).at(-1)?.text).toBe("已停止");
	});

	it("cancels active timers when leaving demo mode", () => {
		vi.useFakeTimers();
		const demo = new Demo();
		demo.send("search", "看看代码");
		demo.send("code", "看看代码");
		demo.dispose();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("direct connection and decisions", () => {
	it("normalizes origins and restricts cleartext to loopback", () => {
		expect(address("wss://example.org/")).toBe("https://example.org");
		expect(address("ws://127.0.0.1:9012")).toBe("http://127.0.0.1:9012");
		for (const url of [
			"http://example.org",
			"ws://192.168.0.1",
			"https://a:b@host",
			"https://host/relay",
			"https://host/?key=1",
		]) {
			expect(() => address(url)).toThrow();
		}
	});

	it("defers escalations and incomplete or misleading command previews to the computer", () => {
		const request: Extract<Interaction, { kind: "tool_approval" }> = {
			kind: "tool_approval",
			id: "p",
			toolCallId: "t",
			toolName: "bash",
			createdAt: 1,
			args: { command: "bun test" },
			display: { kind: "shell", command: "bun test", title: "测试" },
		};
		expect(commandFor(request)).toBe(request.display);
		for (const change of [
			{ unsandboxed: true },
			{ requestedMode: "full-access" as const },
			{ args: { command: "other" } },
			{ args: { command: "bun test", tty: true } },
			{ diffs: [{ path: "file", diff: "change" }] },
		]) {
			expect(commandFor({ ...request, ...change })).toBeUndefined();
		}
		for (const command of ["a".repeat(121), "bun test\nnext", "test\u202E"]) {
			expect(
				commandFor({ ...request, args: { command }, display: { kind: "shell", command, title: "测试" } }),
			).toBeUndefined();
		}
	});
});
