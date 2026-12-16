import { expect, it } from "vitest";
import { commandDraft } from "./command-draft";

it.each([
	["", "goal", "/goal ", 6],
	["ship it", "goal", "/goal ship it", 13],
	["/goal ship it", "skill:review", "/skill:review ship it", 21],
	["/path/to/file is broken", "goal", "/goal /path/to/file is broken", 29],
	["", "", "/", 1],
	["fix the bug", "", "/ fix the bug", 1],
	["/path/x broken", "", "/ /path/x broken", 1],
])("commandDraft(%j, %j)", (draft, name, text, cursor) => {
	expect(commandDraft(draft, name)).toEqual({ text, cursor });
});

it("keeps a command already there when asked for completion", () => {
	expect(commandDraft("/goal ship it", "")).toEqual({ cursor: 5 });
	expect(commandDraft("/", "")).toEqual({ cursor: 1 });
});
