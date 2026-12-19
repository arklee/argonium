import { describe, expect, it } from "vitest";
import { isOwnerAvailable, sortedEntries } from "./registry";

describe("isOwnerAvailable", () => {
	it("shows entries without an owner", () => {
		expect(isOwnerAvailable(undefined, { capabilities: [] })).toBe(true);
	});

	it("requires the capability", () => {
		expect(isOwnerAvailable({ capability: "git" }, { capabilities: [] })).toBe(false);
		expect(isOwnerAvailable({ capability: "git" }, { capabilities: ["git"] })).toBe(true);
	});

	it("checks loaded built-ins for the session", () => {
		const owner = { extension: "builtin:subagent" };
		expect(isOwnerAvailable(owner, { capabilities: [], session: { loadedExtensions: [] } })).toBe(false);
		expect(
			isOwnerAvailable(owner, {
				capabilities: [],
				session: { loadedExtensions: ["builtin:subagent"] },
			}),
		).toBe(true);
	});

	it("keeps entries visible when loaded built-ins are unknown", () => {
		const owner = { extension: "builtin:mcp" };
		expect(isOwnerAvailable(owner, { capabilities: [] })).toBe(true);
	});

	it("needs both capability and extension when both are given", () => {
		const owner = { capability: "subagents" as const, extension: "builtin:subagent" };
		expect(isOwnerAvailable(owner, { capabilities: [], session: { loadedExtensions: ["builtin:subagent"] } })).toBe(
			false,
		);
	});
});

describe("sortedEntries", () => {
	it("sorts by order, keeping registration order for ties", () => {
		const list = [
			{ id: "b", order: 20 },
			{ id: "a", order: 10 },
			{ id: "c", order: 20 },
		] as never[];
		expect(sortedEntries(list).map((x: { id: string }) => x.id)).toEqual(["a", "b", "c"]);
	});
});
