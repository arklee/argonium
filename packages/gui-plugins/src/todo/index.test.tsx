import type { SessionScope, SlotMap } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import activate, { canRebase } from "./index.tsx";

const items: Parameters<typeof canRebase>[0] = [
	{ id: "1", step: "First step", status: "completed" },
	{ id: "2", step: "Current step", status: "in_progress", description: "More context" },
	{ id: "3", step: "Next step", status: "pending" },
];
const live = { items, explanation: "Plan", actionRevision: "r1", callId: "call" };

function render(snapshot: unknown, { readOnly = false, running = false } = {}) {
	const before = structuredClone(snapshot);
	const ref = { id: "a", cwd: "/a", readOnly };
	const call = vi.fn();
	const scope: SessionScope = {
		kind: "session",
		key: "test",
		owner: ref,
		display: ref,
		signal: new AbortController().signal,
		useOwnerStatus: () => (running ? "running" : "idle"),
		extension: { useState: () => snapshot, useEvent: vi.fn(), call },
	};
	let Component!: SlotMap["transcript.progress"]["component"];
	activate({
		gui: {
			useT: () => (key: string) => key,
			add(slot: string, item: SlotMap["transcript.progress"]) {
				expect([slot, item.id, item.order]).toEqual(["transcript.progress", "todo", 10]);
				Component = item.component;
			},
		},
	} as unknown as BuiltinHost);
	const html = renderToStaticMarkup(<Component scope={scope} />);
	expect(snapshot).toEqual(before);
	expect(call).not.toHaveBeenCalled();
	return html;
}

it("hides missing, empty and malformed snapshots", () => {
	expect(render(undefined)).toBe("");
	for (const invalid of [[], null, [null], [{ step: "bad", status: "unknown" }], [{ ...items[0], description: {} }]])
		expect(render({ items: invalid })).toBe("");
});

it("shows live tasks expanded with details and editing controls, without executing anything", () => {
	const html = render(live);
	for (const text of ['aria-expanded="true"', "Plan", "Current step", "More context", "todo.add", "todo.edit"])
		expect(html).toContain(text);
	expect(html).not.toContain("todo.clear");
	expect(html).not.toContain("animate-spin");
});

it("distinguishes the active task without spinning and keeps accessible row states", () => {
	const html = render(live, { running: true });
	for (const label of ["todo.done", "todo.in_progress", "todo.pending"]) expect(html).toContain(label);
	expect(html).not.toContain("animate-spin");
	expect(html.match(/lucide-contrast/g)).toHaveLength(1);
	expect(html).toContain("lucide-circle-check");
	expect(render(live)).not.toContain("lucide-contrast");
});

it("collapses completed tasks and retains legacy clear", () => {
	const html = render({ items: [{ step: "Finished", status: "completed" }] });
	expect(html).toContain('aria-expanded="false"');
	expect(html).toContain("todo.clear");
	expect(html).not.toContain("Finished");
	expect(render({ ...live, items: items.slice(0, 1) }, { readOnly: true })).not.toContain("todo.clear");
});

it("keeps the active task in a short window and only expands its details", () => {
	const list = Array.from({ length: 12 }, (_, i) => ({
		id: String(i),
		step: `Task #${i}.`,
		description: `Details #${i}.`,
		status: i < 8 ? "completed" : i === 8 ? "in_progress" : "pending",
	}));
	const html = render({ ...live, items: list }, { running: true });
	expect(html).toContain("todo.all");
	expect(html).toContain("Details #8.");
	expect(html).not.toContain("Details #9.");
	expect(html).not.toContain("Task #6.");
	expect(html.match(/todo.edit/g)).toHaveLength(5);
	const idle = render({ ...live, items: list });
	expect(idle).toContain("todo.unfinished");
	expect(idle).not.toContain("todo.in_progress");
	list[8]!.status = "completed";
	expect(render({ ...live, items: list })).toContain("Details #9.");
});

it("keeps a draft only across unrelated updates, never across reorder, removal or revision-only changes", () => {
	const changed = items.map((item) => (item.id === "2" ? { ...item, status: "completed" as const } : item));
	expect(canRebase(items, changed, "3")).toBe(true);
	expect(canRebase(items, changed, "2")).toBe(false);
	expect(canRebase(items, changed.toReversed(), "3")).toBe(false);
	expect(canRebase(items, changed.slice(1), "3")).toBe(false);
	expect(canRebase(items, changed)).toBe(false);
	expect(canRebase(items, structuredClone(items), "3")).toBe(false);
});

it("does not offer editing in read-only sessions or without both stable IDs and a revision", () => {
	for (const html of [
		render(live, { readOnly: true }),
		render({ items }),
		render({ ...live, items: [{ step: "Current step", status: "pending" }] }),
	]) {
		expect(html).toContain("Current step");
		expect(html).not.toContain("todo.edit");
		expect(html).not.toContain("todo.add");
	}
});
