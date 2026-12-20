import type { SessionScope, SlotMap } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import activate, { canRebase, TodoDrafts } from "./index.tsx";

const items: Parameters<typeof canRebase>[0] = [
	{ id: "1", step: "First step", status: "completed" },
	{ id: "2", step: "Current step", status: "in_progress", description: "More context" },
	{ id: "3", step: "Next step", status: "pending" },
];
const live = { items, explanation: "Plan", actionRevision: "r1", callId: "call" };

it("restores drafts only for the same writable session, display, list and plugin activation", () => {
	const drafts = new TodoDrafts();
	const owner = { id: "a", cwd: "/", readOnly: false };
	const scope = { owner, display: owner };
	const key = drafts.key(scope, "list");
	const draft = { revision: "r1", base: items, step: "private", description: "", windowStart: 2 };
	drafts.update(key, undefined, draft);
	expect(drafts.get(drafts.key(structuredClone(scope), "list"))).toBe(draft);
	for (const other of [
		{ ...owner, id: "b" },
		{ ...owner, readOnly: true },
	]) {
		expect(drafts.get(drafts.key({ ...scope, owner: other }, "list"))).toBeUndefined();
		expect(drafts.get(drafts.key({ ...scope, display: other }, "list"))).toBeUndefined();
	}
	expect(drafts.get(drafts.key(scope, "other"))).toBeUndefined();
	expect(drafts.key(scope)).toBeUndefined();
	expect(new TodoDrafts().get(key)).toBeUndefined();
	const newer = { ...draft, step: "new" };
	drafts.update(key, draft, newer);
	drafts.update(key, draft, undefined);
	expect(drafts.get(key)).toBe(newer);
	drafts.update(key, newer, undefined);
	expect(drafts.get(key)).toBeUndefined();
	for (let i = 0; i < 17; i++) drafts.update(drafts.key(scope, String(i)), undefined, draft);
	expect(drafts.get(drafts.key(scope, "0"))).toBeUndefined();
	expect(drafts.get(drafts.key(scope, "1"))).toBe(draft);
});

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
	for (const text of ["Plan", "Current step", "More context", "todo.add", "todo.edit"]) expect(html).toContain(text);
	expect(html).not.toContain("todo.clear");
	expect(html).not.toContain("animate-spin");
	expect(html).toContain("todo.unfinished");
	expect(html).not.toContain("aria-expanded");
});

it("distinguishes the active task without spinning and keeps accessible row states", () => {
	const html = render(live, { running: true });
	expect(html).toContain('pathLength="1"');
	expect(html).toContain(`stroke-dashoffset="${1 - 1 / 3}"`);
	for (const label of ["todo.done", "todo.in_progress", "todo.pending"]) expect(html).toContain(label);
	expect(html).not.toContain("animate-spin");
	expect(html.match(/lucide-contrast/g)).toHaveLength(1);
	expect(html).toContain("lucide-circle-check");
	expect(render(live)).not.toContain("lucide-contrast");
	expect(html).not.toContain("data-entering");
	expect(render({ items: items.slice(2) })).toContain('stroke-dashoffset="1"');
});

it("leaves completed tasks visible and retains legacy clear", () => {
	const html = render({ items: [{ step: "Finished", status: "completed" }] });
	expect(html).not.toContain("aria-expanded");
	expect(html).toContain("todo.clear");
	expect(html).toContain("Finished");
	expect(render({ ...live, items: items.slice(0, 1) }, { readOnly: true })).not.toContain("todo.clear");
});

it("counts skipped but not failed tasks as finished and keeps long finished lists editable", () => {
	const list = Array.from({ length: 7 }, (_, i) => ({
		id: String(i),
		step: `Step ${i}`,
		status: i === 6 ? "failed" : "skipped",
	}));
	const failed = render({ ...live, items: list });
	expect(failed).toContain('stroke-dashoffset="1"');
	expect(failed).toContain("todo.skipCount");
	for (const text of ["todo.skipped", "line-through decoration-dashed", "todo.failed", "text-destructive"])
		expect(failed).toContain(text);
	expect(failed).not.toContain("todo.clear");
	list[6]!.status = "completed";
	const done = render({ ...live, items: list });
	expect(done).toContain('stroke-dashoffset="0"');
	expect(done).toContain("todo.clear");
	expect(done).toContain("todo.all");
	expect(done.match(/aria-expanded/g)).toHaveLength(1);
	expect(done.match(/todo.edit/g)).toHaveLength(5);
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
	expect(html).toContain(`stroke-dashoffset="${1 - 8 / 12}"`);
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
