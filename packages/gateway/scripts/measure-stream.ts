/** Run with bun --no-env-file packages/gateway/scripts/measure-stream.ts. No model, network, shell or database. */
import { strictEqual } from "node:assert";
import { applySessionEvent } from "@argonium/shared";
import { canonical, eventsBetween } from "../src/diff.ts";
import { pagedEnvelope } from "../src/history.ts";
import { type DurableEntry, type DurableMessage, projectSession, type SessionMeta } from "../src/project.ts";

const meta: SessionMeta = {
	sessionId: "bench",
	sessionPath: "bench",
	cwd: "/demo",
	permissionMode: "read-only",
	planMode: { active: false, planPath: "plan.md" },
	modelInfo: () => undefined,
	branchPoints: () => undefined,
	previewOf: () => undefined,
};
const entries: DurableEntry[] = [];
function add(kind: string, content: unknown, extra: Partial<DurableMessage> = {}) {
	const id = entries.length + 1;
	entries.push({ id, kind, model: [{ role: kind.slice(3), content, timestamp: id, ...extra }] });
}
const answer = (text: string) => add("pi.assistant", text, { stopReason: "stop" });
for (let n = 0; n < 200; n++) {
	add("pi.user", `请整理第 ${n} 节`);
	answer(`## 进度 ${n}\n\n系统收到工作目录的更新。${"正文内容的流式展示。".repeat(10)}`);
}
const snapshot = (live: object) => projectSession({ entries: [...entries], docs: { "pi.live": live } }, meta, []);
let previous = snapshot({});
const samples: { projection: number; diff: number; bytes: number; reset: boolean }[] = [];
function step(live: object = {}) {
	const start = performance.now();
	const target = snapshot(live);
	const mid = performance.now();
	const { events, exact } = eventsBetween(previous, target);
	const end = performance.now();
	// Check the actual result separately from the timed event generation.
	const reduced = events.reduce(applySessionEvent, previous);
	strictEqual(canonical(reduced), canonical(target));
	samples.push({
		projection: mid - start,
		diff: end - mid,
		bytes: Buffer.byteLength(JSON.stringify(events)),
		reset: !exact,
	});
	previous = reduced; // Like sessions.publish, keep the reducer's rows, not the projection's.
}
function report(label: string) {
	const mean = (values: number[]) => (values.reduce((a, b) => a + b, 0) / values.length).toFixed(3);
	const durations = samples.map((s) => s.projection + s.diff).sort((a, b) => a - b);
	console.log(label, {
		steps: samples.length,
		projectionMs: mean(samples.map((s) => s.projection)),
		diffMs: mean(samples.map((s) => s.diff)),
		p95Ms: durations[Math.floor(samples.length * 0.95)]?.toFixed(3),
		bytes: samples.reduce((n, s) => n + s.bytes, 0),
		resets: samples.filter((s) => s.reset).length,
	});
	samples.length = 0;
}

const section = "增加工具执行的状态反馈。用户正在阅读上一段时，保持滚动位置不动，在视窗底部恢复自动跟随。";
const code = "\n\n```ts\nconst task = await read('config.ts');\nconsole.log(task.name);\n```\n\n";
const table = "\n\n| 路径 | 状态 |\n| --- | --- |\n| 页面 | 完成 |\n| 编辑 | 等待 |\n\n";
const reply = (
	[0, 1, 2]
		.map((n) => `## 章节 ${n}\n\n${(`${section.repeat(3)}\n\n`).repeat(8)}${code}${n === 1 ? table : ""}`)
		.join("") + section.repeat(10)
).slice(0, 4000);
add("pi.user", "给我一份检查报告");
// Fixed window includes a final idle sample after the 3,961-character reply.
for (let n = 20; n <= 4000; n += 20)
	step({
		run: { taskId: "s" },
		generation: { message: { role: "assistant", content: reply.slice(0, n), timestamp: entries.length + 1 } },
	});
answer(reply);
step();
report("assistant");

add("pi.user", "检查命令");
for (let n = 0; n < 30; n++) {
	const id = `c${n}`;
	add("pi.assistant", [{ type: "toolCall", id, name: "bash", arguments: { command: `echo task${n}` } }], {
		stopReason: "toolUse",
	});
	let output = "";
	for (let j = 0; j < (n === 29 ? 100 : 1); j++) {
		output += n === 29 ? `命令输出 ${j} 确认执行结果，等待下一个工具。\n`.repeat(20) : "ok";
		step({ run: { taskId: "t" }, tools: [{ callId: id, name: "bash", status: "running", output }] });
	}
	add("pi.tool-result", output, { toolCallId: id, toolName: "bash", isError: false });
	step({ run: { taskId: "t" }, tools: [] });
}
answer("检查完毕。");
step();
report("tools");

for (let n = 0; n < 2000; n++) {
	add("pi.user", `历史 ${n}`);
	answer(`回复 ${n}`);
}
for (let n = 0; n < 250; n++) {
	const id = `read${n}`;
	add("pi.assistant", [{ type: "toolCall", id, name: "read", arguments: { path: `${n}` } }]);
	add(
		"pi.tool-result",
		[
			{ type: "text", text: "x".repeat(2048) },
			{ type: "text", text: "end" },
		],
		{ toolCallId: id },
	);
}
add("pi.assistant", [{ type: "toolCall", id: "large", name: "bash", arguments: {} }]);
previous = snapshot({});
let output = "文".repeat(512 * 1024);
for (let n = 0; n < 80; n++) {
	output += `${n} 确认✅\n`;
	step({ run: { taskId: "l" }, tools: [{ callId: "large", name: "bash", status: "running", output }] });
}
report(`large (${entries.length} entries, 512K UTF-16 prefix)`);
const final = {
	sessionId: "bench",
	seq: 1,
	event: {
		type: "tool_ended" as const,
		toolCallId: "large",
		isError: false,
		output,
		imageCount: 0,
	},
};
const paged = pagedEnvelope(final, previous);
strictEqual(paged.reuse?.head, output.length);
console.log("tool completion", {
	fullBytes: Buffer.byteLength(JSON.stringify(final)),
	pagedBytes: Buffer.byteLength(JSON.stringify(paged)),
});
