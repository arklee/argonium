import type { SessionScope, SlotMap } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { beforeEach, expect, it, vi } from "vitest";
import activate from "./index.tsx";

const mocks = vi.hoisted(() => ({
	active: false as boolean | undefined,
	setActive: vi.fn(async () => {}),
	notify: vi.fn(),
}));

function setup(readOnly = false) {
	const ref = { id: "a", cwd: "/a", readOnly };
	const scope = {
		kind: "session",
		key: "test",
		owner: ref,
		display: ref,
		signal: new AbortController().signal,
		useOwnerStatus: () => "idle",
	} as SessionScope;
	const slots: Record<string, unknown> = {};
	const host = {
		notify: mocks.notify,
		ui: {},
		planMode: { useActive: () => mocks.active, setActive: mocks.setActive },
		gui: {
			useT: () => (key: string) => key,
			add(slot: string, item: { id: string }) {
				slots[slot] = item;
				return () => {};
			},
		},
	} as unknown as BuiltinHost;
	activate(host);
	return { scope, menu: slots["composer.menu"] as SlotMap["composer.menu"], slots };
}

beforeEach(() => {
	mocks.active = false;
	mocks.setActive.mockClear();
});

it("registers the toolbar pill and a menu row", () => {
	const { slots } = setup();
	expect(Object.keys(slots).sort()).toEqual(["composer.action", "composer.menu"]);
});

it("menu row turns plan mode on and off", () => {
	const { scope, menu } = setup();
	const off = menu.useMenuItem(scope);
	expect(off).toMatchObject({ label: "planMode.label", description: "planMode.menu.turnOn", checked: false });
	off?.onSelect?.();
	expect(mocks.setActive).toHaveBeenCalledWith(scope, true);

	mocks.active = true;
	const on = menu.useMenuItem(scope);
	expect(on).toMatchObject({ description: "planMode.menu.turnOff", checked: true });
	on?.onSelect?.();
	expect(mocks.setActive).toHaveBeenLastCalledWith(scope, false);
});

it("menu row is hidden without plan mode support or in read-only sessions", () => {
	mocks.active = undefined;
	const unsupported = setup();
	expect(unsupported.menu.useMenuItem(unsupported.scope)).toBeNull();
	mocks.active = false;
	const readOnly = setup(true);
	expect(readOnly.menu.useMenuItem(readOnly.scope)).toBeNull();
});
