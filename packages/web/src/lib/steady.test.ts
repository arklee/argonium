import { describe, expect, it } from "vitest";
import { type SteadyState, steadyPush, steadySettle } from "./steady";

const same = (a: string, b: string) => a === b;
const start: SteadyState<string> = { shown: "a", shownAt: 0 };

describe("steadyPush", () => {
	it("shows a change at once when the shown value has stood long enough", () => {
		expect(steadyPush(start, "b", 900, 800, same)).toEqual({ state: { shown: "b", shownAt: 900 } });
	});

	it("holds a quick change, keeping only the latest waiting value", () => {
		const first = steadyPush(start, "b", 100, 800, same);
		expect(first).toEqual({ state: { shown: "a", shownAt: 0, waiting: { value: "b" } }, wakeAt: 800 });
		const second = steadyPush(first.state, "c", 300, 800, same);
		expect(second).toEqual({ state: { shown: "a", shownAt: 0, waiting: { value: "c" } }, wakeAt: 800 });
		expect(steadySettle(second.state, 800)).toEqual({ shown: "c", shownAt: 800 });
	});

	it("drops the waiting value when the shown one comes back", () => {
		const held = steadyPush(start, "b", 100, 800, same).state;
		expect(steadyPush(held, "a", 200, 800, same)).toEqual({ state: { shown: "a", shownAt: 0 } });
		expect(steadySettle({ shown: "a", shownAt: 0 }, 800)).toEqual({ shown: "a", shownAt: 0 });
	});

	it("shows an immediate value without waiting", () => {
		expect(steadyPush(start, "done", 10, 800, same, true)).toEqual({ state: { shown: "done", shownAt: 10 } });
	});
});
