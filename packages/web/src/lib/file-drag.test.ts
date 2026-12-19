import { expect, it, vi } from "vitest";
import { BACKEND_PATH_TYPE, claimTreeRowDrop } from "./file-drag";

function drag(types = [BACKEND_PATH_TYPE]) {
	return {
		dataTransfer: { types, dropEffect: "none" as DataTransfer["dropEffect"] },
		preventDefault: vi.fn(),
		stopPropagation: vi.fn(),
	};
}

it.each([true, false])("never delegates a tree row to the root drop target (directory = %s)", (isDir) => {
	const event = drag();
	expect(claimTreeRowDrop(event, isDir)).toBe(isDir);
	expect(event.dataTransfer.dropEffect).toBe(isDir ? "move" : "none");
	expect(event.preventDefault).toHaveBeenCalledOnce();
	expect(event.stopPropagation).toHaveBeenCalledOnce();
});

it("leaves unrelated drags alone", () => {
	const event = drag(["Files"]);
	expect(claimTreeRowDrop(event, true)).toBe(false);
	expect(event.stopPropagation).not.toHaveBeenCalled();
});
