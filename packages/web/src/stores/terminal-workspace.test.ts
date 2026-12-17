import { expect, it, vi } from "vitest";
import { restoreTerminals, terminalLaunch } from "./terminal-workspace";

it("reload offers just the owner's PTYs in creation order until explicitly terminated", () => {
	const data = new Map<string, string>();
	vi.stubGlobal("sessionStorage", {
		getItem: (key: string) => data.get(key),
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key),
	});
	try {
		const a = terminalLaunch(1, "one");
		const b = terminalLaunch(2, "one");
		b.ready("second", "zsh");
		a.ready("first", "sh");
		expect(restoreTerminals("one").map((item) => item.getState().terminalId)).toEqual(["first", "second"]);
		expect(restoreTerminals("two")).toEqual([]);
		a.forget();
		expect(restoreTerminals("one").map((item) => item.getState().terminalId)).toEqual(["second"]);
		b.forget();
		expect(data.size).toBe(0);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("still binds a launch to its own tab with browser storage disabled", () => {
	vi.stubGlobal("sessionStorage", undefined);
	try {
		const a = terminalLaunch(1, "owner");
		a.ready("id", "shell");
		expect(a.getState()).toMatchObject({ index: 1, terminalId: "id", initialTitle: "shell" });
		expect(restoreTerminals("owner")).toEqual([]);
	} finally {
		vi.unstubAllGlobals();
	}
});
