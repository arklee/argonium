import type { ExtensionInfo } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { isOwnerAvailable, sortedEntries } from "./registry";

const ext = (id: string, enabled: boolean): ExtensionInfo => ({
	id,
	name: id,
	path: id,
	source: "builtin",
	builtin: true,
	enabled,
});

describe("isOwnerAvailable", () => {
	it("shows entries without an owner", () => {
		expect(isOwnerAvailable(undefined, { capabilities: [] })).toBe(true);
	});

	it("requires the capability", () => {
		expect(isOwnerAvailable({ capability: "git" }, { capabilities: [] })).toBe(false);
		expect(isOwnerAvailable({ capability: "git" }, { capabilities: ["git"] })).toBe(true);
	});

	it("prefers the session's loaded extensions over the global policy", () => {
		const owner = { extension: "builtin:subagent" };
		const globalExtensions = [ext("builtin:subagent", true)];
		expect(isOwnerAvailable(owner, { capabilities: [], session: { loadedExtensions: [] }, globalExtensions })).toBe(
			false,
		);
		expect(
			isOwnerAvailable(owner, {
				capabilities: [],
				session: { loadedExtensions: ["builtin:subagent"] },
				globalExtensions,
			}),
		).toBe(true);
	});

	it("falls back to the global policy, then to shown", () => {
		const owner = { extension: "builtin:mcp" };
		expect(isOwnerAvailable(owner, { capabilities: [], globalExtensions: [ext("builtin:mcp", false)] })).toBe(false);
		expect(isOwnerAvailable(owner, { capabilities: [], globalExtensions: [] })).toBe(true);
		expect(isOwnerAvailable(owner, { capabilities: [] })).toBe(true);
	});

	it("needs both capability and extension when both are given", () => {
		const owner = { capability: "subagents" as const, extension: "builtin:subagent" };
		expect(isOwnerAvailable(owner, { capabilities: [], session: { loadedExtensions: ["builtin:subagent"] } })).toBe(
			false,
		);
	});

	it("hides session entries whose built-in extension yielded to another provider", () => {
		const owner = { extension: "builtin:goal", target: "session" as const };
		expect(
			isOwnerAvailable(owner, {
				capabilities: [],
				session: { loadedExtensions: ["builtin:goal"], yieldedBuiltins: ["builtin:goal"] },
			}),
		).toBe(false);
		expect(
			isOwnerAvailable(owner, {
				capabilities: [],
				session: { loadedExtensions: ["builtin:goal"] },
			}),
		).toBe(true);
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
