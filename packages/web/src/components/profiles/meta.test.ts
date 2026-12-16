import { expect, it } from "vitest";
import { draftFields, draftFromConfig, draftFromDefaults, draftToConfig, shellOptions } from "./meta";

it("offers both shell tiers and preserves a choice the backend no longer offers", () => {
	expect(shellOptions("bash", "None").map((o) => o.value)).toEqual(["bash", "exec_command", "none"]);
	const draft = draftFromConfig({ mode: "direct", owner: "argon", shellTool: "future_shell" });
	expect(shellOptions(draft.shellTool, "None")).toContainEqual({
		value: "future_shell",
		label: "future_shell",
		disabled: true,
	});
	expect(draftToConfig(draft, undefined)).toMatchObject({ shellTool: "future_shell" });
});

it("defaults the script entry to run_code and VM state to persistent", () => {
	expect(draftFromDefaults({ mode: "script" })).toMatchObject({ scriptEntry: "run_code", vmStateMode: "persistent" });
	expect(draftFromConfig({ mode: "script_only", owner: "argon" }).scriptEntry).toBe("run_code");
});

it("preserves script entry and VM state choices in save and preset overrides, even across mode switches", () => {
	for (const scriptEntry of ["exec", "run_code"] as const) {
		for (const vmStateMode of ["persistent", "per-call"] as const) {
			const config = {
				mode: "script_only",
				scriptEntry,
				vmStateMode,
				owner: "argon" as const,
				presetId: "codex",
				presetVersion: 1,
			};
			const draft = draftFromConfig(config);
			expect(draftToConfig(draft, undefined)).toMatchObject({
				mode: "script_only",
				scriptEntry,
				vmStateMode,
				presetId: "codex",
				presetVersion: 1,
			});
			expect(draftFields({ ...draft, mode: "direct" }, undefined)).toMatchObject({ scriptEntry, vmStateMode });
		}
	}
});

it("saves only slots that differ from their default, keeping a cleared default as empty", () => {
	const mode = {
		id: "direct",
		label: "Direct",
		description: "",
		promptSlots: [
			{ id: "preamble", label: "System prompt", target: "customPrompt" as const, defaultText: "Default opener" },
			{ id: "rules", label: "General rules", target: "rules" as const, defaultText: "- Be concise" },
			{ id: "append", label: "Additional instructions", target: "append" as const },
		],
	};
	const draft = draftFromDefaults({ mode: "direct" });
	const slotsOf = (slots: Record<string, string>) => draftFields({ ...draft, slots }, mode).prompt?.slots;
	expect(slotsOf({ preamble: " Default opener\n", rules: "- Be concise", append: "" })).toBeUndefined();
	expect(slotsOf({ rules: "  " })).toEqual({ rules: "" });
	expect(slotsOf({ rules: "- Answer in Chinese", append: "Extra" })).toEqual({
		rules: "- Answer in Chinese",
		append: "Extra",
	});
});
