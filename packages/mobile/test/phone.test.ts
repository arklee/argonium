import { type AgentClient, createEmptySessionState, type Interaction } from "@argonium/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Demo } from "../src/demo";
import { address, findModel, pair, Remote, visibleProjects } from "../src/remote";
import { blocks, commandFor, messages, progress, sections, todoWindow } from "../src/thread";

describe("mobile navigation", () => {
	it("gives approvals priority over running sessions and searches the title or project", () => {
		const demo = new Demo();
		const threads = demo.list().map((s, i) => ({ ...s, running: i !== 1, waiting: i === 2 }));
		expect(sections(threads, "").map((s) => s.data.map((row) => row.id))).toEqual([["code"], ["search"], ["notes"]]);
		expect(sections(threads, "  AtLaS ").map((s) => s.title)).toEqual(["等你确认", "进行中"]);
		expect(sections(threads, "笔记")[0]?.data[0]?.id).toBe("notes");
		expect(sections(threads, "missing")).toEqual([]);
		demo.dispose();
	});

	it("shows pinned and newly added projects first and excludes hidden paths", () => {
		const projects = [
			{ cwd: "/old" },
			{ cwd: "/hidden", hidden: true, pinned: true },
			{ cwd: "/new", addedAt: 100 },
			{ cwd: "/pinned", name: "Atlas", pinned: true },
		];
		expect(visibleProjects(projects).map((p) => p.cwd)).toEqual(["/pinned", "/new", "/old"]);
		expect(projects[0]?.cwd).toBe("/old");
	});
});

describe("phone transcript", () => {
	it("counts skipped and failed steps without marking a failure complete or active", () => {
		const items = [
			{ step: "检查", status: "completed" as const },
			{ step: "构建", status: "skipped" as const },
		];
		expect(todoWindow(items, false, false)).toMatchObject({
			done: 1,
			total: 1,
			finished: true,
			rows: [{ label: "已完成" }, { label: "已跳过" }],
		});
		const plan = todoWindow([...items, { step: "部署", status: "failed" }], true, false);
		expect(plan).toMatchObject({ done: 1, total: 2, finished: false, summary: "失败 · 部署" });
		expect(plan.rows[2]).toMatchObject({ label: "失败", highlight: false });
	});

	it("moves only explicitly carried lists across interruptions, even without retained tool rows", () => {
		const state = createEmptySessionState({ sessionId: "s", cwd: "/test" });
		const snapshot = { listId: "l", runId: "r", items: [{ step: "检查", status: "pending" as const }] };
		const todoCarry = { callId: "a", snapshot };
		const user = { kind: "user", timestamp: 1, text: "补充", imageCount: 0 } as const;
		const assistant = { kind: "assistant", timestamp: 2, streaming: false } as const;
		const call = { type: "toolCall", toolCallId: "a", name: "update_plan", args: {} } as const;
		state.status = "running";
		state.items = [
			{ ...assistant, id: "plan", blocks: [call] },
			{ ...user, id: "u1", todoCarry },
			{ ...user, id: "u2", todoCarry },
			{ ...assistant, id: "answer", blocks: [{ type: "text", text: "结果" }] },
		];
		const current = { ...snapshot, callId: "a", items: [{ step: "测试", status: "in_progress" }] };
		state.extensionStates = { "builtin:todo": current };
		expect(messages(state)).toMatchObject([
			{ id: "u1" },
			{ id: "u2" },
			{ role: "todo", todo: current, live: true, defaultExpanded: true },
			{ id: "answer" },
		]);
		state.extensionStates = { "builtin:todo": { ...current, callId: "other" } };
		state.items.push({ ...user, id: "next" });
		expect(messages(state).slice(-3)).toMatchObject([
			{ role: "todo", todo: snapshot, live: false, defaultExpanded: false },
			{ id: "answer" },
			{ id: "next" },
		]);
	});

	it("focuses long plans on active work, then pending work, without reviving stopped steps", () => {
		const items = Array.from({ length: 10 }, (_, i) => ({
			step: String(i + 1),
			status: i === 7 ? ("in_progress" as const) : ("pending" as const),
		}));
		const preview = todoWindow(items, true, false);
		expect(preview.rows.map((row) => row.number)).toEqual([7, 8, 9]);
		expect(preview.rows[1]).toMatchObject({ highlight: true, label: "进行中" });
		expect(todoWindow(items, true, true).rows).toHaveLength(10);
		const stopped = todoWindow(items, false, false);
		expect(stopped.summary).toBe("未完成 · 8");
		expect(stopped.rows[1]).toMatchObject({ highlight: false, label: "未完成" });
		const pending = items.map(({ step }, i) => ({
			step,
			status: i < 9 ? ("completed" as const) : ("pending" as const),
		}));
		expect(todoWindow(pending, true, false).rows[2]).toMatchObject({ number: 10, highlight: true });
	});

	it("keeps one plan per turn before both streaming and final answers", () => {
		const state = createEmptySessionState({ sessionId: "s", cwd: "/test" });
		const plan = { items: [{ step: "检查", description: "运行测试", status: "pending" as const }] };
		const current = { callId: "c", items: [{ step: "检查", status: "completed" as const }] };
		const call = (toolCallId: string) => ({ type: "toolCall" as const, toolCallId, name: "update_plan", args: {} });
		for (const id of ["a", "b", "c"]) {
			state.tools[id] = { ...call(id), status: "done", todo: plan };
		}
		const assistant = { kind: "assistant", timestamp: 3, streaming: false } as const;
		state.items = [
			{ ...assistant, id: "first", blocks: [call("a"), { type: "text", text: "开始" }] },
			{ kind: "user", id: "u", timestamp: 3, text: "继续", imageCount: 0 },
			{ ...assistant, id: "second", streaming: true, blocks: [call("b"), call("c"), { type: "text", text: "完成" }] },
		];
		state.extensionStates = { "builtin:todo": current };
		state.status = "running";
		expect(messages(state)).toMatchObject([
			{ role: "todo", todo: plan, defaultExpanded: false },
			{ role: "assistant" },
			{ role: "user" },
			{ role: "todo", todo: current, live: true, defaultExpanded: true },
			{ role: "assistant" },
		]);
		state.extensionStates = { "builtin:todo": { callId: "c", ...plan } };
		expect(messages(state).at(-2)).toMatchObject({ role: "todo", todo: plan, live: true, defaultExpanded: true });
		state.items.push({ ...assistant, id: "stop", blocks: [], stopReason: "aborted" });
		expect(messages(state).slice(3)).toMatchObject([
			{ role: "todo", live: false, defaultExpanded: false },
			{ role: "assistant" },
			{ role: "error" },
		]);
		state.items.pop();
		state.extensionStates = { "builtin:todo": { callId: "c", items: [] } };
		expect(messages(state).slice(3)).toMatchObject([{ role: "assistant" }]);
		state.extensionStates = { "builtin:todo": current };
		state.status = "idle";
		expect(messages(state).slice(3)).toMatchObject([
			{ role: "todo", todo: current, live: false, defaultExpanded: false },
			{ role: "assistant" },
		]);
		state.extensionStates = { "builtin:todo": { items: [] } };
		expect(messages(state).slice(3)).toMatchObject([{ role: "assistant" }]);
		state.extensionStates = {};
		state.tools.c!.todo = { items: [] };
		expect(messages(state).slice(3)).toMatchObject([{ role: "assistant" }]);
		state.extensionStates = { "builtin:todo": plan };
		state.tools = {};
		expect(messages(state).map((row) => row.role)).toEqual(["assistant", "user", "todo", "assistant"]);
		state.items.push({ kind: "user", id: "other", timestamp: 5, text: "其他问题", imageCount: 0 });
		state.status = "running";
		expect(messages(state).slice(-3)).toMatchObject([
			{ role: "todo", live: false },
			{ role: "assistant" },
			{ role: "user" },
		]);
	});

	it("shows only completed edit diffs, including nested edits, without treating previews or undos as changes", () => {
		const state = createEmptySessionState({ sessionId: "s", cwd: "/test" });
		state.items = [
			{
				kind: "assistant",
				id: "a",
				timestamp: 1,
				streaming: false,
				blocks: [{ type: "toolCall", name: "script", toolCallId: "t", args: {} }],
			},
		];
		const edit = {
			parentToolCallId: "t",
			name: "edit",
			args: {},
			diffs: [{ path: "src/add.ts", diff: "+1 return a + b;" }],
		};
		for (const status of ["running", "blocked", "error", "done"] as const) {
			state.tools[status] = { ...edit, status, toolCallId: status };
		}
		expect(messages(state)).toMatchObject([{ role: "change", path: "src/add.ts", text: "+1 return a + b;" }]);
		state.tools.done!.diffs![0]!.undone = true;
		expect(messages(state)).toEqual([]);
	});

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
		const partial = messages(get())[1]!;
		if (partial.role !== "assistant") throw new Error("Missing partial response");
		vi.runAllTimers();
		const rows = messages(get());
		expect(rows).toHaveLength(2);
		if (rows[1]?.role !== "assistant") throw new Error("Missing final response");
		expect(rows[1].text.startsWith(partial.text)).toBe(true);
		expect(rows[1].text).toContain("全部通过");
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
		expect(messages(demo.get("search")!).at(-1)).toMatchObject({ text: expect.stringContaining("已取消") });
		expect(demo.get(other)).toBe(stopped);
		expect(messages(stopped).at(-1)).toMatchObject({ text: "已停止" });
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
	it("filters out the scripted model and switches only the active session, preserving provider identity", async () => {
		const model = { provider: "account", id: "coder", name: "Coder", reasoning: true };
		const other = { ...model, provider: "second" };
		const faux = { ...model, provider: "faux" };
		const state = createEmptySessionState({ sessionId: "s", cwd: "/test" });
		const request = vi.fn(async (method: string) => {
			switch (method) {
				case "models.list":
					return { models: [model, other, faux] };
				case "projects.list":
					return { projects: [{ cwd: state.cwd }] };
				case "sessions.list":
					return { sessions: [] };
				case "sessions.create":
					return { state, seq: 0 };
				default:
					return {};
			}
		});
		const subscribe = () => () => {};
		const phone = new Remote({
			connection: { status: "connected" },
			hasCapability: () => false,
			onSessionEvent: subscribe,
			onGlobalEvent: subscribe,
			onConnectionChange: subscribe,
			request,
			close: vi.fn(),
		} as unknown as AgentClient);
		await phone.refresh();
		await phone.create({ cwd: state.cwd });
		expect(phone.models).toEqual([model, other]);
		expect(findModel(phone.models, other)).toBe(other);
		await expect(phone.setModel("s", faux)).rejects.toThrow();
		await expect(phone.setModel("inactive", other)).rejects.toThrow();
		await phone.setModel("s", other);
		expect(request).toHaveBeenCalledWith("sessions.setModel", {
			sessionId: "s",
			model: { provider: "second", id: "coder" },
			sessionOnly: true,
		});
		phone.dispose();
		expect(phone.models).toBeUndefined();
	});

	it("validates the origin and short code before contacting the gateway, and accepts only device tokens", async () => {
		const send = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token: "owner-secret" }) });
		vi.stubGlobal("fetch", send);
		try {
			const { signal } = new AbortController();
			await expect(pair("http://192.168.0.2", "ABCD1234", signal)).rejects.toThrow();
			await expect(pair("https://example.org", "invalid", signal)).rejects.toThrow();
			expect(send).not.toHaveBeenCalled();
			await expect(pair("wss://example.org/", " abcd-1234 ", signal)).rejects.toThrow("设备凭据无效");
			expect(send).toHaveBeenCalledWith(
				"https://example.org/pair",
				expect.objectContaining({ method: "POST", redirect: "error", signal }),
			);
			expect(JSON.parse(send.mock.calls[0]![1].body)).toEqual({ code: "ABCD1234", name: "Argonium Mobile" });
		} finally {
			vi.unstubAllGlobals();
		}
	});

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
