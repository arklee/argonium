import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RunIcon } from "@/components/RunIcon";
import { ThinkingBlock } from "@/components/ThinkingBlock";
import { CallIcon } from "@/components/ToolSummary";
import type { Group, Tools } from "@/lib/transcript/types";
import { ProcessGroup } from "./ProcessGroup";
import { StatusLine } from "./StatusLine";

vi.mock("react-i18next", async (original) => ({
	...(await original<typeof import("react-i18next")>()),
	useTranslation: () => ({
		t: (key: string, vars?: { names?: string }) => (vars?.names ? `${key}:${vars.names}` : key),
	}),
}));
vi.mock("@/stores/app", () => ({ useApp: () => undefined }));

const call = {
	toolCallId: "vm",
	name: "exec",
	args: {},
	display: { kind: "script" as const, title: "exec", source: "code", language: "ts" },
};
const group: Group = {
	key: "a",
	live: true,
	summary: { counts: [], failed: 0 },
	steps: [{ type: "call", key: "vm", call }],
};

function header(tools: Tools, pending = new Set<string>()) {
	return renderToStaticMarkup(<ProcessGroup group={group} tools={tools} pending={pending} onToggle={() => {}} />);
}

it("shows the actual MCP wait on the collapsed live group, with approvals taking priority", () => {
	const tool = { ...call, status: "running" as const };
	const tools = { vm: { ...tool, waitingNamespaces: ["mcp__docs", "mcp__browser"] } };
	expect(header(tools)).toContain("tools.waitingMcp:docs, browser");
	expect(header(tools, new Set(["vm"]))).toContain("tools.waitingApproval");
	expect(header(tools, new Set(["vm"]))).not.toContain("tools.waitingMcp");
	expect(header({ vm: tool })).not.toContain("tools.waitingMcp");
});

it("ignores waits of calls outside the group", () => {
	const other = { ...call, toolCallId: "other", status: "running" as const, waitingNamespaces: ["mcp__docs"] };
	expect(header({ vm: { ...call, status: "running" }, other })).not.toContain("tools.waitingMcp");
});

it("renders failure summary in muted gray without destructive styling", () => {
	const html = header({ vm: { ...call, status: "error" } });
	expect(html).toContain("tools.failures");
	expect(html).not.toContain("text-destructive");
	expect(html).toContain("text-muted-foreground");
});

it("keeps parallel actions recognizable and reserves continuous motion for the status text", () => {
	const shell = { kind: "shell" as const, title: "bash", command: "ls" };
	const glyph = (html: string) => html.match(/<path [^>]*d="([^"]+)"/)?.[1];
	const running = renderToStaticMarkup(<CallIcon state="running" display={shell} />);
	expect(glyph(running)).toBeTruthy();
	expect(glyph(running)).toBe(glyph(renderToStaticMarkup(<CallIcon state="done" display={shell} />)));
	expect(glyph(running)).not.toBe(glyph(renderToStaticMarkup(<CallIcon state="running" display={call.display} />)));
	const html = renderToStaticMarkup(
		<>
			<ThinkingBlock id="t" streaming text="Thinking" />
			<RunIcon status="running" />
			<RunIcon status="running" waitingApproval />
			<StatusLine status={{ type: "working" }} startedAt={Date.now() - 5000} />
		</>,
	);
	expect(html).toContain("text-amber-500");
	expect(html.match(/argon-shimmer/g)).toHaveLength(1);
	expect(html).toMatch(/argon-shimmer[^>]*>chat.working<\/span>/);
	expect(header({ vm: { ...call, status: "running" } }) + running + html).not.toMatch(
		/animate-spin|animate-pulse|argon-loading-ring/,
	);
});

it("uses the counted call for the title even when a running script precedes it", () => {
	const other = { ...call, toolCallId: "other", args: { description: "Read configuration" } };
	const mixed: Group = {
		...group,
		steps: [...group.steps, { type: "call", key: "other", call: other }],
	};
	const tools: Tools = { vm: { ...call, status: "running" }, other: { ...other, status: "done" } };
	const html = renderToStaticMarkup(
		<ProcessGroup group={mixed} tools={tools} pending={new Set()} onToggle={() => {}} />,
	);
	expect(html.split("</button>")[0]).toContain("Read configuration");
});

it("shows taskTitle without repeating the action phrase inline when taskTitle is set", () => {
	const titled: Group = {
		key: "titled",
		live: false,
		taskTitle: "Implement rail",
		summary: { counts: [{ category: "command", count: 3 }], failed: 0 },
		steps: [{ type: "call", key: "vm", call }],
	};
	const html = renderToStaticMarkup(
		<ProcessGroup group={titled} tools={{ vm: { ...call, status: "done" } }} pending={new Set()} onToggle={() => {}} />,
	);
	expect(html).toContain("Implement rail");
	expect(html).toContain("tools.calls");
	expect(html).toContain('title="Implement rail · code"');
	expect(html.split("</button>")[0]).not.toContain(">code<");
});
