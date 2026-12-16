import { describe, expect, it } from "vitest";
import type { DurableView } from "./project.ts";
import { navigationTarget, sessionTree } from "./tree.ts";

let next = 0;
const user = (text: string) => ({ id: ++next, kind: "pi.user", model: [{ role: "user", content: text }] });
const answer = (text: string) => ({ id: ++next, kind: "pi.assistant", model: [{ role: "assistant", content: text }] });
const view = (...texts: string[]): DurableView => ({
	entries: texts.flatMap((text) => [user(text), answer(`re ${text}`)]),
	docs: {},
});

describe("sessionTree", () => {
	// c1: a b c — c2 edits b (forked at 1): a b2 — c3 continues from a (forked at 1, nothing of its own yet).
	const sources = [
		{ conversationId: 1, view: view("a", "b", "c") },
		{ conversationId: 2, view: view("a", "b2") },
		{ conversationId: 3, view: view("a") },
	];
	const branches = [
		{ conversationId: 2, parent: 1, at: 1 },
		{ conversationId: 3, parent: 1, at: 1 },
	];
	const tree = sessionTree("s", sources, branches, 2);
	const byText = (text: string) => tree.snapshot.nodes.find((node) => node.userPreview === text)!;

	it("shares what came before a fork and owns the rest", () => {
		expect(tree.snapshot.nodes.map((node) => node.userPreview)).toEqual(["a", "b", "c", "b2"]);
		expect(tree.snapshot.rootIds).toEqual([byText("a").id]);
		expect(byText("a").childIds).toEqual([byText("b").id, byText("b2").id]);
		expect(byText("c").parentId).toBe(byText("b").id);
		expect(tree.snapshot.branchCount).toBe(2);
	});

	it("marks the shown branch", () => {
		expect(tree.snapshot.activeLeafId).toBe(byText("b2").id);
		expect(tree.snapshot.nodes.filter((node) => node.isOnActivePath).map((node) => node.userPreview)).toEqual([
			"a",
			"b2",
		]);
		expect(byText("b2").assistantPreview).toBe("re b2");
	});

	it("navigates to a branch that ends at the node, or forks", () => {
		expect(navigationTarget(tree, byText("c").id, false)).toEqual({ show: "1" });
		// The newest conversation that ends at "a".
		expect(navigationTarget(tree, byText("a").id, false)).toEqual({ show: "3" });
		expect(navigationTarget(tree, byText("b").id, true)).toEqual({ show: "1" });
		const fork = navigationTarget(tree, byText("b").id, false);
		expect(fork).toMatchObject({ fork: { conversationId: 1, usersThrough: 2 } });
		expect(navigationTarget(tree, "nope", false)).toBeUndefined();
	});

	it("keeps labels", () => {
		const labelled = sessionTree("s", sources, branches, 1, { [byText("b").id]: "here" });
		expect(labelled.snapshot.nodes.find((node) => node.userPreview === "b")?.label).toBe("here");
	});
});
