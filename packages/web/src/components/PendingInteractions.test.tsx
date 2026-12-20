import { createEmptySessionState, type Interaction } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import "@/i18n";
import { PendingInteractions } from "./PendingInteractions";
import { PlanReview } from "./PlanApprovalCard";
import { InteractionSummary } from "./transcript/InteractionSummary";

vi.mock("@/lib/theme", () => ({ useShikiThemes: () => ["github-light", "github-dark"] }));
vi.mock("@/gui/adapters/file-navigation", () => ({ useFileNavigation: () => undefined }));

const common = { id: "a", toolCallId: "call", createdAt: 1 };
const plan = {
	...common,
	kind: "plan_approval",
	title: "Network retries",
	plan: "# Retry policy",
	planPath: "/plans/s.md",
} as const;
const render = (...items: Interaction[]) => {
	const session = createEmptySessionState({ sessionId: "s", cwd: "/repo" });
	session.pendingInteractions = items;
	return renderToStaticMarkup(<PendingInteractions session={session} />);
};

it("shows the path even for a single diff, keeps broader grants collapsed and pages through requests", () => {
	const path = "client/retry.ts";
	const html = render(
		{
			...common,
			kind: "tool_approval",
			toolName: "edit",
			args: { path },
			display: { kind: "file_change", title: "edit", files: [{ path, op: "update" }] },
			diffs: [{ path, diff: "-1 old\n+1 new" }],
			suggestedRule: { tool: "edit" },
		},
		{ ...plan, id: "b" },
	);
	expect(html).toContain("Allow editing client/retry.ts?");
	expect(html).toContain("Allow once");
	expect(html).toContain("Next request");
	expect(html).toContain('aria-expanded="false"');
	expect(html).not.toContain("Network retries");
	expect(html).toContain("<fieldset disabled");
});

it("shows both endpoints when approving a single move-only patch", () => {
	const html = render({
		...common,
		kind: "tool_approval",
		toolName: "apply_patch",
		args: {},
		display: {
			kind: "file_change",
			title: "apply_patch",
			files: [{ op: "move", path: "file.txt", movePath: "../outside.txt" }],
		},
		diffs: [{ path: "file.txt", diff: "" }],
	});
	expect(html).toContain("file.txt");
	expect(html).toContain("../outside.txt");
});

it("keeps multiple questions together with the initial page incomplete", () => {
	const html = render({
		...common,
		kind: "ask",
		prompts: [
			{ id: "q1", title: "Which format?", multiple: true, choices: [{ id: "c1", label: "CSV", recommended: true }] },
			{ id: "q2", title: "File name?", multiple: false, choices: [] },
		],
	});
	expect(html).toContain("Question 1 of 2");
	expect(html).toContain('aria-label="Which format?"');
	expect(html).toContain('aria-keyshortcuts="1"');
	expect(html).toContain('aria-multiselectable="true"');
	expect(html).toContain('aria-label="Other answer"');
	expect(html).toContain("Recommended");
	expect(html).not.toContain("File name?");
	expect(html).toContain("Next");
});

it("shows only the answer field and actions for a single free-text question", () => {
	const html = render({
		...common,
		kind: "ask",
		prompts: [{ id: "q1", title: "File name?", multiple: false, choices: [], placeholder: "report.csv" }],
	});
	expect(html).toContain("<textarea");
	expect(html).toContain('placeholder="report.csv"');
	expect(html).toContain("Cancel");
	expect(html).toContain("Submit");
	expect(html).not.toContain('role="tablist"');
	expect(html).not.toContain('role="listbox"');
	expect(html).not.toContain("1–9 select");
});

it("offers review and three actions inline, and leaves an old proposal readable without approval buttons", () => {
	const html = render(plan);
	for (const text of ["Retry policy", "Review plan", "Request changes", "Implement", "New session"])
		expect(html).toContain(text);
	const archived = renderToStaticMarkup(
		<PlanReview plan={{ interaction: plan, sessionId: "s" }} cwd="/repo" expanded onExpand={vi.fn()} />,
	);
	expect(archived).toContain("Retry policy");
	expect(archived).toContain("This version is no longer pending");
	expect(archived).not.toContain("Request changes");
});

it("summarizes submitted choices, notes, and revision feedback as text", () => {
	const ask = renderToStaticMarkup(
		<InteractionSummary
			result={{ kind: "ask", cancelled: false, questions: [{ title: "Format?", answer: "CSV", notes: "UTF-8" }] }}
		/>,
	);
	expect(ask).toContain("Answered 1 question");
	expect(ask).toContain("Format?");
	expect(ask).toContain("CSV");
	expect(ask).toContain("UTF-8");
	const revise = renderToStaticMarkup(
		<InteractionSummary result={{ kind: "plan", decision: "revise", feedback: "<check> timeout" }} />,
	);
	expect(revise).toContain("Plan returned for revision");
	expect(revise).toContain("&lt;check&gt; timeout");
});
