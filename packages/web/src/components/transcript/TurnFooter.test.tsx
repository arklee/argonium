import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import "@/i18n";
import { t } from "@/i18n";
import type { Tools, Turn } from "@/lib/transcript/types";
import { TurnFooter } from "./TurnFooter";

let git = true;
vi.mock("@/slots/hooks", () => ({ useSlot: () => (git ? [{ id: "git" }] : []) }));
vi.mock("@/stores/app", () => ({
	useApp: (select: (app: unknown) => unknown) =>
		select({ activeSessionId: "s", sessionStates: { s: { cwd: "/repo" } } }),
}));
vi.mock("@/components/MessageActions", () => ({}));
vi.mock("@/components/transcript/TurnChangesCard", () => ({ TurnChangesCard: () => <div data-turn-changes="" /> }));
vi.mock("@/stores/side-panel", () => ({}));
vi.mock("@/stores/git-workspace", () => ({}));

it("offers workspace inspection even without an edit diff, only for commands in the active workspace", () => {
	const turn: Turn = { id: "turn", items: [], entries: [], status: "done", startedAt: 1, liveStartedAt: 1 };
	const render = (status: Tools[string]["status"], name = "bash", cwd = "/repo") => {
		const tools: Tools = { b: { name, status, toolCallId: "b", args: {}, parentToolCallId: "script" } };
		return renderToStaticMarkup(<TurnFooter sessionId="s" turn={turn} tools={tools} cwd={cwd} last />);
	};
	const label = t("chat.workspaceScope");
	expect(render("done")).toContain(label);
	expect(render("done")).not.toContain("data-turn-changes");
	expect(render("error")).toContain(label);
	expect(render("blocked")).not.toContain(label);
	expect(render("done", "read")).not.toContain(label);
	expect(render("done", "bash", "/different")).not.toContain(label);
	git = false;
	expect(render("done")).not.toContain(label);
});
