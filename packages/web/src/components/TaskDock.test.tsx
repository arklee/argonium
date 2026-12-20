import { createEmptySessionState, type SessionJob } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { openLog } from "@/lib/job-log";
import { jobResult } from "@/lib/transcript/jobs";
import { TranscriptSessionContext } from "@/lib/transcript/session-context";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import * as disclosure from "./Collapse";
import { JobDock, JobsPanel } from "./JobsPanel";
import { SubagentDock } from "./subagents/SubagentDock";
import { taskDeadlines } from "./TaskDock";
import { ToolCallCard } from "./ToolCallCard";
import { Notice } from "./transcript/Notice";

vi.mock("@/stores/app", async (original) => {
	const app = await original<typeof import("@/stores/app")>();
	const select = (selector: (state: ReturnType<typeof app.useApp.getState>) => unknown) =>
		selector(app.useApp.getState());
	return { ...app, useApp: Object.assign(select, app.useApp) };
});

const session = createEmptySessionState({ sessionId: "parent", cwd: "/work" });
const job: SessionJob = {
	id: "bdddf2",
	toolCallId: "call",
	status: "running",
	command: "bun test",
	cwd: session.cwd,
	startedAt: 1,
	background: true,
	tty: false,
};

afterEach(async () => {
	vi.restoreAllMocks();
	useApp.setState(useApp.getInitialState(), true);
	useSidePanel.setState(useSidePanel.getInitialState(), true);
	await setLanguagePreference("system");
});

it("summarizes only running commands without mounting their controls or replaying finished commands", async () => {
	await setLanguagePreference("zh-CN");
	const foreground = { ...job, id: "a9af9b", background: false };
	const done = { ...job, id: "fe9d2e", status: "exited" as const };
	const html = renderToStaticMarkup(<JobDock session={{ ...session, jobs: [job, done, foreground] }} />);
	expect(html).toContain('aria-expanded="false"');
	expect(html).toContain("2 条命令 · 前台运行 1 · 后台运行 1");
	expect(html).not.toContain("bun test");
	expect(html).not.toContain("停止命令");
	expect(renderToStaticMarkup(<JobDock session={{ ...session, jobs: [done] }} />)).toBe("");
});

it("keeps the permission warning visible while folded and every running command actionable when opened", async () => {
	await setLanguagePreference("zh-CN");
	const other = {
		...job,
		id: "a9af9b",
		command: "bun lint",
		background: false,
		permissionMode: "full-access" as const,
	};
	const old = { ...job, id: "fe9d2e", command: "old command", status: "exited" as const };
	const dock = <JobDock session={{ ...session, permissionMode: "workspace-write", jobs: [job, old, other] }} />;
	expect(renderToStaticMarkup(dock)).toContain("较高权限");
	const { Collapse } = disclosure;
	vi.spyOn(disclosure, "Collapse").mockImplementationOnce((props) => <Collapse {...props} open />);
	const html = renderToStaticMarkup(dock);
	expect(html).toContain("bun test");
	expect(html).toContain("bun lint");
	expect(html).toContain("转入后台");
	expect(html).not.toContain("old command");
	expect(html.match(/aria-label="停止命令"/g)).toHaveLength(2);
	openLog(session.sessionId, other);
	expect(useSidePanel.getState()).toMatchObject({ open: true, selected: "job:parent:a9af9b" });
});

it("folds subagents into one summary while keeping approvals, the panel and held results accessible", async () => {
	await setLanguagePreference("zh-CN");
	const agent = { id: "a", agent: "Explore", handle: "alpha", description: "inspect", status: "running" as const };
	const dock = (
		<SubagentDock
			busy={false}
			open={vi.fn()}
			draft={vi.fn()}
			deliver={vi.fn()}
			records={[
				{ ...agent, activity: "reading files", stop: vi.fn() },
				{ ...agent, id: "b", handle: "bravo", description: "test", waitingApproval: true, stop: vi.fn() },
				{ ...agent, id: "c", delivery: "held", status: "completed" },
				{ ...agent, id: "d", handle: "delta", description: "build", stop: vi.fn() },
				{ ...agent, id: "e", handle: "echo", status: "queued" },
			]}
		/>
	);
	const folded = renderToStaticMarkup(dock);
	expect(folded).toContain('aria-expanded="false"');
	expect(folded).toContain("4 个子代理 · 1 个等待审批 · 运行中 2 · 排队中 1");
	expect(folded).toContain('aria-label="显示全部子代理"');
	expect(folded).toContain("现在交给 agent");
	expect(folded).not.toContain("reading files");
	expect(folded).not.toContain("停止子代理");

	const { Collapse } = disclosure;
	vi.spyOn(disclosure, "Collapse").mockImplementationOnce((props) => <Collapse {...props} open />);
	const html = renderToStaticMarkup(dock);
	expect(html).toContain(">reading files</span>");
	expect(html).toContain(">等待审批</span>");
	expect(html).toContain('class="sr-only">运行中</span>');
	expect(html).toContain("bravo");
	expect(html.match(/aria-label="停止子代理"/g)).toHaveLength(3);
	expect(html).toContain("现在交给 agent");
});

it("lingers only for observed completions, without reviving dismissed rows until a new run", () => {
	const live = taskDeadlines(new Map(), new Set(["a", "b"]), 0);
	const recent = taskDeadlines(live, new Set(["b"]), 1_000);
	expect(recent.get("a")).toBe(16_000);
	expect(taskDeadlines(recent, new Set(["b"]), 16_000)).toEqual(new Map([["b", Infinity]]));
	recent.delete("a");
	expect(taskDeadlines(recent, new Set(["b"]), 2_000).has("a")).toBe(false);
	expect(taskDeadlines(recent, new Set(["a", "b"]), 2_000)).toEqual(live);
});

it("renders the three historical job headers as localized outcomes, not raw exit codes", async () => {
	await setLanguagePreference("zh-CN");
	const ended = { ...job, status: "exited" as const, endedAt: 8001 };
	const call = { toolCallId: "call", name: "bash", status: "done" as const, args: { description: "运行测试" } };
	useApp.setState({
		activeSessionId: session.sessionId,
		sessionStates: { parent: { ...session, jobs: [ended], tools: { call } } },
	});
	for (const [title, status, duration] of [
		["[background job a9af9b ended after 7s] [exit code: 133]", "后台命令执行失败", "7 秒"],
		["[background job bdddf2 ended after 8s] [exit code: 0]", "后台命令已完成", "8 秒"],
		["[background job fe9d2e ended after 72s] [exit code: 0]", "后台命令已完成", "1 分 12 秒"],
	] as const) {
		const html = renderToStaticMarkup(
			<TranscriptSessionContext.Provider value="parent">
				<Notice
					item={{ kind: "notice", variant: "info", title, text: "$ bun test\nresult", id: "n", timestamp: 9000 }}
				/>
			</TranscriptSessionContext.Provider>,
		);
		expect(html).toContain(status);
		expect(html).toContain(duration);
		expect(html).toContain('aria-expanded="false"');
		expect(html).not.toMatch(/text-emerald|rounded-xl border/);
		expect(html.includes("运行测试")).toBe(title.includes(job.id));
		for (const raw of ["exit code", "退出码", "background job", "$ bun test", job.id]) expect(html).not.toContain(raw);
	}
});

it("keeps late batch output and links the live log only for the matching launch", async () => {
	await setLanguagePreference("zh-CN");
	const title = "[background job bdddf2 ended after 8s] [exit code: 0]";
	const notice = { kind: "notice", variant: "info", id: "n", title, timestamp: 8000 } as const;
	const completion = { ...jobResult(title)!, notice, text: "late output" };
	const ended = { ...job, status: "exited" as const, endedAt: 8001 };
	useApp.setState({ activeSessionId: session.sessionId, sessionStates: { parent: { ...session, jobs: [ended] } } });
	const render = (toolCallId: string) =>
		renderToStaticMarkup(
			<TranscriptSessionContext.Provider value="parent">
				<ToolCallCard
					evidenceOnly
					call={{
						toolCallId,
						name: "bash",
						args: {},
						display: { kind: "shell", title: "bash", command: "bun test" },
						completion,
					}}
					tool={{ toolCallId, name: "bash", args: {}, status: "done", output: "early output" }}
				/>
			</TranscriptSessionContext.Provider>,
		);
	const html = render("call");
	expect(html).toContain("late output");
	expect(html).toContain("early output");
	expect(html).toContain("日志");
	expect(html).not.toContain("后台命令已完成");
	expect(render("different")).not.toContain("日志");
});

it("collapses one batch of shell results without hiding a failed check", async () => {
	await setLanguagePreference("zh-CN");
	const title = "[background job bdddf2 ended after 8s] [exit code: 0]";
	const { Collapse } = disclosure;
	for (const code of [0, 3]) {
		const additional = [{ title: `[background job a9af9b ended after 7s] [exit code: ${code}]` }];
		const item = { kind: "notice", variant: "info", title, shell: { additional }, id: "n", timestamp: 9000 } as const;
		const html = renderToStaticMarkup(<Notice item={item} />);
		expect(html).toContain(code ? "2 条后台命令中有 1 条失败" : "2 条后台命令均已完成");
		expect(html.match(/aria-expanded="false"/g)).toHaveLength(1);
		vi.spyOn(disclosure, "Collapse").mockImplementationOnce((props) => <Collapse {...props} open />);
		const expanded = renderToStaticMarkup(<Notice item={item} />);
		expect(expanded).toContain("8 秒");
		expect(expanded).toContain("7 秒");
		expect(expanded.includes("后台命令执行失败")).toBe(code !== 0);
	}
});

it("does not leak batch item.text into child notices without text and treats stopped jobs as non-failed", async () => {
	await setLanguagePreference("zh-CN");
	const { Collapse } = disclosure;
	const item = {
		kind: "notice" as const,
		variant: "info" as const,
		title: "[background job bdddf2 ended after 8s] [exit code: 0]",
		text: "first-only-output",
		shell: {
			additional: [{ title: "[background job a9af9b ended after 7s] [stopped by the user]" }],
		},
		id: "n",
		timestamp: 9000,
	};
	const html = renderToStaticMarkup(<Notice item={item} />);
	expect(html).toContain("2 条后台命令中有 1 条已停止");
	expect(html).not.toContain("text-destructive");
	vi.spyOn(disclosure, "Collapse").mockImplementation((props) => <Collapse {...props} open />);
	const expanded = renderToStaticMarkup(<Notice item={item} />);
	expect(expanded.match(/first-only-output/g)).toHaveLength(1);
});

it("distinguishes collect and uncollected jobs in JobsPanel", async () => {
	await setLanguagePreference("zh-CN");
	const collectRunning = { ...job, id: "c11111", completion: "collect" as const };
	const uncollectedDone = {
		...job,
		id: "c22222",
		status: "exited" as const,
		endedAt: 5000,
		completion: "collect" as const,
		uncollected: true,
	};
	useApp.setState({
		activeSessionId: session.sessionId,
		sessionStates: { parent: { ...session, jobs: [collectRunning, uncollectedDone] } },
	});
	const html = renderToStaticMarkup(<JobsPanel />);
	expect(html).toContain("后台 · 待收取");
	expect(html).toContain("未收取");
});

it("distinguishes stops and interruptions without claiming unknown notices are successes", () => {
	const head = "[background job a9af9b ended after 7s]";
	expect(jobResult(`${head} [stopped by the user]`)?.status).toBe("stopped");
	expect(jobResult(`${head} [ended by signal 9]`)?.status).toBe("interrupted");
	expect(jobResult(`${head} [could not start: EACCES]`)?.status).toBe("notStarted");
	expect(jobResult("[background job a9af9b was stopped: the gateway restarted]")?.status).toBe("restarted");
	expect(jobResult(`${head} [unknown]`)).toBeUndefined();
	expect(jobResult(`other ${head} [exit code: 0]`)).toBeUndefined();
});
