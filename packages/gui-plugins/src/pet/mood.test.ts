import type { ActivitySession } from "@argonium/gui-sdk";
import { describe, expect, it } from "vitest";
import { baseMood, reaction } from "./mood.ts";
import { parsePrefs } from "./prefs.ts";

const item = (id: string, status: ActivitySession["status"]): ActivitySession => ({ id, title: id, status, cwd: "/" });

describe("pet mood", () => {
	it("ranks waiting over running over idle", () => {
		expect(baseMood([item("a", "running"), item("b", "awaiting")])).toBe("attention");
		expect(baseMood([item("a", "running"), item("b", "completed")])).toBe("working");
		expect(baseMood([item("b", "completed")])).toBe("idle");
	});

	it("reacts once to a newly finished session, errors first", () => {
		expect(reaction([item("a", "running")], [item("a", "completed")])).toBe("done");
		expect(reaction([item("a", "completed")], [item("a", "completed")])).toBeUndefined();
		expect(reaction([], [item("a", "completed"), item("b", "error")])).toBe("error");
		expect(reaction([item("a", "error")], [])).toBeUndefined();
	});

	it("parses stored preferences defensively", () => {
		const defaults = { enabled: false, scale: 1, placement: "desktop", dnd: false, skin: "argon" };
		expect(parsePrefs(null)).toEqual(defaults);
		expect(parsePrefs('{"enabled":true,"scale":9}')).toEqual({ ...defaults, enabled: true, scale: 2 });
		expect(parsePrefs("not json")).toEqual(defaults);
		expect(parsePrefs('{"dnd":true,"skin":""}')).toEqual({ ...defaults, dnd: true });
	});
});
