import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Group, Tools } from "@/lib/transcript/types";
import { ProcessGroup } from "./ProcessGroup";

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
