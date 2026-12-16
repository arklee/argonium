import { expect, it } from "vitest";
import { useTerminalWorkspace } from "./terminal-workspace";

it("shares selection within a cwd and clears only the requested workspace", () => {
	const { setActiveTerminal } = useTerminalWorkspace.getState();
	setActiveTerminal("/a", "one");
	setActiveTerminal("/b", "two");
	const { byCwd } = useTerminalWorkspace.getState();
	setActiveTerminal("/a", undefined);
	expect(byCwd["/a"]?.terminal).toBe("one");
	expect(useTerminalWorkspace.getState().byCwd["/a"]?.terminal).toBeUndefined();
	expect(useTerminalWorkspace.getState().byCwd["/b"]).toBe(byCwd["/b"]);
});
