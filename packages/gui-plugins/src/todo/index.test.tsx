import type { SessionScope, SlotMap } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import activate from "./index.tsx";

const mocks = vi.hoisted(() => ({
	expanded: false,
	status: "running" as "running" | "idle" | undefined,
	items: [
		{ step: "First step", status: "completed" },
		{ step: "Current step", status: "in_progress" },
		{ step: "Next step", status: "pending" },
	],
}));

vi.mock("react", async (importOriginal) => ({
	...(await importOriginal<typeof import("react")>()),
	useState: () => [mocks.expanded, vi.fn()],
}));

function render(items: unknown = mocks.items) {
	const ref = { id: "a", cwd: "/a", readOnly: false };
	const scope: SessionScope = {
		kind: "session",
		key: "test",
		owner: ref,
		display: ref,
		signal: new AbortController().signal,
		useOwnerStatus: () => mocks.status ?? "idle",
		extension: { useState: () => ({ items }), useEvent: vi.fn(), call: vi.fn() },
	};
	let Component!: SlotMap["composer.status"]["component"];
	activate({
		gui: {
			useT: () => (key: string) => key,
			add(slot: string, item: SlotMap["composer.status"]) {
				expect([slot, item.id, item.order]).toEqual(["composer.status", "todo", 10]);
				Component = item.component;
			},
		},
	} as unknown as BuiltinHost);
	return renderToStaticMarkup(<Component scope={scope} />);
}

it("hides empty or invalid snapshots and offers clear only for completed lists", () => {
	for (const items of [[], null, [null], [{ step: "bad", status: "unknown" }]]) expect(render(items)).toBe("");
	expect(render()).not.toContain("todo.clear");
	expect(render([{ step: "finished", status: "completed" }])).toContain("todo.clear");
});

describe.each([false, true])("TodoBar (expanded: %s)", (expanded) => {
	beforeEach(() => {
		mocks.expanded = expanded;
		mocks.status = "running";
	});

	it("stops animating after the run settles, preserves progress, and resumes on the next run", () => {
		const originalItems = structuredClone(mocks.items);
		expect(render().match(/animate-spin/g)).toHaveLength(expanded ? 2 : 1);

		mocks.status = "idle";
		const settled = render();
		expect(settled).not.toContain("animate-spin");
		expect(settled).toContain("Current step");
		expect(mocks.items).toEqual(originalItems);

		mocks.status = "running";
		expect(render().match(/animate-spin/g)).toHaveLength(expanded ? 2 : 1);
	});

	it("does not animate a saved plan when the owner is idle", () => {
		mocks.status = undefined;
		expect(render()).not.toContain("animate-spin");
	});
});
