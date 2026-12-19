import { createEmptySessionState, type ToolCallState } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ExecutionRequest } from "@/lib/transcript/execution";
import { ExecutionDetails } from "./ExecutionDetails";
import { ExecutionPanel } from "./ExecutionPanel";

vi.mock("react-i18next", async (original) => ({
	...(await original<typeof import("react-i18next")>()),
	useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/stores/app", async (original) => ({
	...(await original<typeof import("@/stores/app")>()),
	useActiveSession: () => session,
}));

const call = {
	toolCallId: "cmd",
	name: "bash",
	display: { kind: "shell" as const, title: "bash", command: "ls -a" },
	args: { command: "ls -a", description: "argument detail" },
};
const tool: ToolCallState = { ...call, status: "done", output: "result detail", recordedSource: "builtin:shell" };
const request: ExecutionRequest = {
	number: 1,
	item: {
		kind: "assistant",
		id: "a",
		model: "test-model",
		timestamp: 10,
		streaming: false,
		blocks: [
			{ type: "thinking", text: "redacted content", redacted: true },
			{ type: "text", text: "model response" },
			{ type: "toolCall", ...call },
		],
		usage: { input: 100, output: 20, cacheRead: 30, cacheWrite: 0, totalTokens: 150, costTotal: 0 },
	},
	calls: [{ call, rowKey: "group-a:2" }],
};
const session = {
	...createEmptySessionState({ sessionId: "parent", cwd: "/repo" }),
	items: [request.item],
	tools: { cmd: tool },
};
const props = { request, cwd: session.cwd, approval: false, locate: vi.fn(), onBack: vi.fn() };

it("keeps the overview focused on models and tool targets, not the detail panes", () => {
	const html = renderToStaticMarkup(<ExecutionPanel />);
	for (const label of ["test-model", "bash", "ls -a"]) expect(html).toContain(label);
	for (const detail of ["model response", "argument detail", "result detail", "tree.usage.cacheRead"])
		expect(html).not.toContain(detail);
});

it("shows model metrics and output apart from tool results and omits redacted blocks", () => {
	const html = renderToStaticMarkup(<ExecutionDetails {...props} />);
	for (const label of ["tree.usage.cacheRead", "model response", "bash"]) expect(html).toContain(label);
	for (const detail of ["redacted content", "argument detail", "result detail"]) expect(html).not.toContain(detail);
});

it("starts on arguments for normal calls and output for failures", () => {
	const detail = (state: ToolCallState) =>
		renderToStaticMarkup(<ExecutionDetails {...props} operation={request.calls[0]} tool={state} />);
	const normal = detail(tool);
	expect(normal).toContain("argument detail");
	expect(normal).toContain("builtin:shell");
	expect(normal).not.toContain("result detail");
	const failed = detail({ ...tool, status: "error" });
	expect(failed).toContain("result detail");
	expect(failed).not.toContain("argument detail");
});
