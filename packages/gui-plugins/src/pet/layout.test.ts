import type { Reminder } from "@argonium/gui-sdk";
import { expect, it } from "vitest";
import { petLayout } from "./layout.ts";
import { enqueueReminder } from "./reminders.ts";

it("keeps the default size and leaves room for the panel at maximum scale", () => {
	expect(petLayout({ width: 96, height: 96 }, 1).collapsed).toEqual({ width: 120, height: 104 });
	const { box, collapsed, aboveHeight } = petLayout({ width: 512, height: 512 }, 1.5);
	expect(box.width).toBe(box.height);
	expect(aboveHeight).toBeGreaterThanOrEqual(240);
	expect(collapsed.height + aboveHeight + 8).toBeLessThanOrEqual(560);
});

it("fits wide skins proportionally inside both hosts", () => {
	for (const viewport of [undefined, { width: 260, height: 320 }]) {
		const { box, collapsed, aboveHeight } = petLayout({ width: 512, height: 256 }, 2, viewport);
		expect(box.width).toBe(2 * box.height);
		expect(collapsed.width).toBe(viewport ? 248 : 480); // Height limits the smaller viewport.
		expect(collapsed.height + aboveHeight + 8).toBe(viewport?.height ?? 560);
	}
});

it("retains pending inputs when transient bubbles overflow and replaces by key", () => {
	const input: Reminder = { kind: "input", key: "pending", title: "Waiting" };
	let list = [input];
	for (let i = 0; i < 20; i++) list = enqueueReminder(list, { kind: "completed", key: String(i), title: "Done" });
	expect(list.map((x) => x.key)).toEqual(["pending", "12", "13", "14", "15", "16", "17", "18", "19"]);
	list = enqueueReminder(list, { ...input, title: "Updated" });
	expect(list).toHaveLength(9);
	expect(list.at(-1)?.title).toBe("Updated");
});
