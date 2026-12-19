import type { SubagentInfo } from "@argonium/shared";
import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import "@/i18n";
import { SubagentEditorDialog } from "./SubagentsSection";

vi.mock("@/stores/app", () => ({ useApp: vi.fn() }));
vi.mock("@/stores/settings", () => ({ useSettings: vi.fn() }));

// Render portal contents on the server and exercise the actual form submission.
let submit: () => void;
vi.mock("@/components/ui/dialog", async (original) => ({
	...(await original<typeof import("@/components/ui/dialog")>()),
	DialogContent({ children }: { children: ReactNode }) {
		Children.forEach(children, (child) => {
			if (isValidElement<{ onSubmit: (event: { preventDefault: () => void }) => void }>(child) && child.type === "form")
				submit = () => child.props.onSubmit({ preventDefault: vi.fn() });
		});
		return children;
	},
}));

vi.mock("./parts", () => ({
	Choice({ value, options }: { value: string; options: { value: string }[] }) {
		return <span>{`${value} of ${options.map((option) => option.value).join(",")}`}</span>;
	},
}));

const agent: SubagentInfo = {
	name: "review",
	source: "user",
	description: "Review",
	systemPrompt: "Check the diff.",
	tools: ["read", "bash", "grep", "find", "ls"],
};

it("shows an allowlist containing bash as custom, with separate visible permission controls", () => {
	const onSave = vi.fn();
	const html = renderToStaticMarkup(
		<SubagentEditorDialog
			editor={{ mode: "edit", agent }}
			onSave={onSave}
			onClose={vi.fn()}
			onRequestReset={vi.fn()}
		/>,
	);
	expect(html).toContain("custom of all,custom");
	expect(html).toContain("__inherit__ of __inherit__,read-only");
	expect(html).toContain("read, bash, grep, find, ls");
	submit();
	expect(onSave).toHaveBeenCalledWith({
		originalName: agent.name,
		name: agent.name,
		description: agent.description,
		systemPrompt: agent.systemPrompt,
		tools: agent.tools,
	});
});

it("keeps read-only permissions, context and turn limits when copying a preset with all tools", () => {
	const seed = { ...agent, tools: undefined, permissionMode: "read-only" as const, maxTurns: 7, inheritContext: true };
	const onSave = vi.fn();
	const html = renderToStaticMarkup(
		<SubagentEditorDialog
			editor={{ mode: "create", seed }}
			onSave={onSave}
			onClose={vi.fn()}
			onRequestReset={vi.fn()}
		/>,
	);
	expect(html).toContain("all of all,custom");
	expect(html).toContain("read-only of __inherit__,read-only");
	submit();
	expect(onSave).toHaveBeenCalledWith({
		name: "review-copy",
		description: agent.description,
		systemPrompt: agent.systemPrompt,
		permissionMode: "read-only",
		maxTurns: 7,
		inheritContext: true,
	});
});
