import type { GuiHost, SessionScope, SlotMap } from "@argonium/gui-sdk";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import activate from "./index.tsx";

const mocks = vi.hoisted(() => ({
	expanded: false,
	status: "idle" as "idle" | "running",
	call: vi.fn(async () => ({ ok: true })),
	notify: vi.fn(),
	prompt: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(async () => "Updated objective"),
}));

vi.mock("react", async (importOriginal) => ({
	...(await importOriginal<typeof import("react")>()),
	useState: () => [mocks.expanded, vi.fn()],
}));

function setup(goalState: unknown, readOnly = false) {
	const ref = { id: "a", cwd: "/a", readOnly };
	const scope: SessionScope = {
		kind: "session",
		key: "test",
		owner: ref,
		display: ref,
		signal: new AbortController().signal,
		useOwnerStatus: () => mocks.status,
		extension: {
			useState: () => goalState,
			useEvent: vi.fn(),
			call: mocks.call,
		},
	};
	let entry!: SlotMap["composer.status"];
	let menu!: SlotMap["composer.menu"];
	const host = {
		notify: mocks.notify,
		gui: {
			useT: () => (key: string) => key,
			dialogs: {
				confirm: vi.fn(),
				prompt: mocks.prompt,
				select: vi.fn(),
			},
			add(slot: string, item: SlotMap["composer.status"] | SlotMap["composer.menu"]) {
				if (slot === "composer.menu") {
					expect([item.id, item.order]).toEqual(["goal", 10]);
					menu = item as SlotMap["composer.menu"];
				} else {
					expect([slot, item.id, item.order]).toEqual(["composer.status", "goal", 5]);
					entry = item as SlotMap["composer.status"];
				}
				return () => {};
			},
		},
	} as unknown as GuiHost;
	activate(host);
	return { scope, entry, menu };
}

beforeEach(() => {
	mocks.expanded = false;
	mocks.status = "idle";
	mocks.call.mockClear();
	mocks.notify.mockClear();
	mocks.prompt.mockClear();
});

function findButton(node: unknown, label: string): React.ReactElement<{ onClick: () => void }> | undefined {
	if (!node || typeof node !== "object") return undefined;
	if (Array.isArray(node)) {
		for (const child of node) {
			const found = findButton(child, label);
			if (found) return found;
		}
		return undefined;
	}
	const el = node as React.ReactElement<{ "aria-label"?: string; children?: unknown; onClick?: () => void }>;
	if (typeof el.type === "function") {
		return findButton((el.type as (p: unknown) => unknown)(el.props), label);
	}
	if (el.type === "button" && el.props?.["aria-label"] === label) {
		return el as React.ReactElement<{ onClick: () => void }>;
	}
	return findButton(el.props?.children, label);
}

const paused = { objective: "Ship D58", status: "paused", turns: 1, tokens: 500, actionRevision: "r1" };

function markup(state: unknown, readOnly = false) {
	const { scope, entry } = setup(state, readOnly);
	const Comp = entry.component;
	return renderToStaticMarkup(<Comp scope={scope} />);
}

function click(action: string, status = "paused") {
	const { scope, entry } = setup({ ...paused, status });
	const Comp = entry.component as React.FC<{ scope: typeof scope }>;
	findButton(Comp({ scope }), `goal.actions.${action}`)!.props.onClick();
}

describe("builtin:goal GUI plugin (public GuiHost only)", () => {
	it("renders old backend state without sending unsupported RPCs, even when expanded", () => {
		expect(markup(undefined)).toBe("");
		mocks.expanded = true;
		for (const status of ["active", "paused", "complete"]) {
			const html = markup({ ...paused, status, actionRevision: undefined });
			expect(html).toContain("Ship D58");
			expect(html).toContain(`goal.status.${status}`);
			expect(html).not.toContain("goal.actions.");
		}
	});

	it("disables mutations for read-only or busy owners", () => {
		mocks.expanded = true;
		expect(markup(paused, true).match(/disabled=""/g)).toHaveLength(5);
		mocks.status = "running";
		expect(markup(paused).match(/disabled=""/g)).toHaveLength(5);
		expect(markup({ ...paused, status: "active" })).not.toContain('disabled=""');
	});

	it.each(["pause", "resume", "complete", "clear"])("calls %s through the session extension", (action) => {
		mocks.expanded = true;
		click(action, action === "pause" ? "active" : "paused");
		expect(mocks.call).toHaveBeenCalledWith(action, { expectedRevision: "r1" });
	});

	it("offers live edits and reopening only when supported", () => {
		for (const status of ["active", "complete"]) {
			expect(markup({ ...paused, status })).not.toContain("goal.actions.edit");
			const html = markup({ ...paused, status, liveEdit: true });
			expect(html).toContain("goal.actions.edit");
			if (status === "complete") expect(html).toContain("goal.actions.reopen");
		}
	});

	it("shows a restored goal and offers a budget increase instead of a doomed resume", () => {
		const html = markup({ ...paused, stopReason: "restored", budget: 100 });
		expect(html).toContain("goal.reason.restored");
		expect(html).toContain("goal.actions.budget");
		expect(html).not.toContain("goal.actions.resume");
	});

	it("resumes with a validated total and the revision captured before the dialog", async () => {
		mocks.expanded = true;
		mocks.prompt.mockResolvedValueOnce("500");
		click("budget");
		await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledWith("error", "goal.invalidBudget"));
		expect(mocks.call).not.toHaveBeenCalled();
		mocks.prompt.mockResolvedValueOnce("700");
		click("budget");
		await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledWith("resume", { budget: 700, expectedRevision: "r1" }));
	});

	it("submits the revision from before the dialog opened", async () => {
		click("edit");
		expect(mocks.prompt).toHaveBeenCalledWith(expect.objectContaining({ kind: "session" }), {
			title: "goal.actions.edit",
			defaultValue: "Ship D58",
			multiline: true,
		});
		await vi.waitFor(() =>
			expect(mocks.call).toHaveBeenCalledWith("edit", { objective: "Updated objective", expectedRevision: "r1" }),
		);
	});

	it.each([undefined, "  ", " Ship D58 "])("skips cancelled or unchanged edits (%s)", async (answer) => {
		mocks.prompt.mockResolvedValueOnce(answer);
		click("edit");
		await mocks.prompt.mock.results[0]!.value;
		expect(mocks.call).not.toHaveBeenCalled();
	});

	it("reports RPC errors", async () => {
		mocks.call.mockRejectedValueOnce({ code: "failed", message: "Stale revision" });
		click("edit");
		await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledWith("error", "Stale revision"));
	});
});

it("adds a menu row that inserts /goal, hidden in read-only sessions", () => {
	const { scope, menu } = setup(undefined);
	expect(menu.useMenuItem(scope)).toEqual({
		label: "goal.menu.label",
		description: "goal.menu.description",
		icon: "target",
		command: "goal",
	});
	const readOnly = setup(undefined, true);
	expect(readOnly.menu.useMenuItem(readOnly.scope)).toBeNull();
});
