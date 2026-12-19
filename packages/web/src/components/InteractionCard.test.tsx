import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import "@/i18n";
import { InteractionCard } from "./InteractionCard";

it("only offers deny and allow for one-time tool approvals even if a rule was suggested", () => {
	const render = (onceOnly?: boolean) =>
		renderToStaticMarkup(
			<InteractionCard
				sessionId="session"
				interaction={{
					kind: "tool_approval",
					id: "approval",
					createdAt: 1,
					toolCallId: "call",
					toolName: "exec_command",
					args: { cmd: "pwd", workdir: "packages/shared" },
					onceOnly,
					sessionGrantLabel: "session-grant",
					suggestedRule: { tool: "exec_command", command: "saved-rule" },
				}}
				onRespond={() => {}}
			/>,
		);
	const normal = render();
	// Remembering a rule is opt-in. Only eligible approvals get the scope menu.
	expect(normal).toContain('aria-haspopup="menu"');
	expect(normal.match(/<button\b/g)).toHaveLength(3);
	expect(normal).not.toMatch(/session-grant|saved-rule/);
	const restricted = render(true);
	expect(restricted).toContain("packages/shared");
	expect(restricted).not.toContain('aria-haspopup="menu"');
	expect(restricted).not.toMatch(/session-grant|saved-rule/);
	expect(restricted.match(/<button\b/g)).toHaveLength(2);
});
