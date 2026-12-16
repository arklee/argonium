import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import "@/i18n";
import { ProcessBar } from "./ProcessBar";

vi.mock("@/stores/app", () => ({
	useApp: (selector: (s: unknown) => unknown) =>
		selector({ connection: { status: "connected" }, hasCapability: (c: string) => c === "codex.process" }),
	getClient: () => ({ request: vi.fn() }),
}));

const process = (id: number, command: string) => ({ id, toolCallId: `t${id}`, command, startedAt: Date.now() });

describe("ProcessBar", () => {
	it("renders nothing without running processes", () => {
		expect(renderToStaticMarkup(<ProcessBar sessionId="s" processes={[]} />)).toBe("");
	});

	it("shows one process with a stop button, and collapses several to the newest", () => {
		const one = renderToStaticMarkup(<ProcessBar sessionId="s" processes={[process(1, "npm run dev")]} />);
		expect(one).toContain("npm run dev");
		expect(one).toContain("Stop command");
		expect(one).not.toContain("background command");
		const many = renderToStaticMarkup(
			<ProcessBar sessionId="s" processes={[process(1, "npm run dev"), process(2, "npm test -- --watch")]} />,
		);
		expect(many).toContain("2 background commands");
		expect(many).toContain("npm test -- --watch");
		expect(many).not.toContain("npm run dev");
	});
});
