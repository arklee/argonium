import type { SessionScope, SlotMap } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import activate from "./index.tsx";

const items = [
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
	expect(render(live, { running: true }).match(/animate-spin/g)).toHaveLength(1);
});

it("collapses completed tasks and retains legacy clear", () => {
	const html = render({ items: [{ step: "Finished", status: "completed" }] });
	expect(html).toContain('aria-expanded="false"');
	expect(html).toContain("todo.clear");
	expect(html).not.toContain("Finished");
	expect(render({ ...live, items: items.slice(0, 1) }, { readOnly: true })).not.toContain("todo.clear");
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
