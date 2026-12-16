import { expect, test } from "vitest";
import { type Branch, branchPoints, neighbour, partAt } from "./branches.ts";

// 1 is the first conversation. 2 edits its message 1; 3 edits message 1 again (from 2); 4 edits message 0 of 3;
// 5 edits message 2 of conversation 1.
const branches: Branch[] = [
	{ conversationId: 2, parent: 1, at: 1 },
	{ conversationId: 3, parent: 2, at: 1 },
	{ conversationId: 4, parent: 3, at: 0 },
	{ conversationId: 5, parent: 1, at: 2 },
];

test("finds where two conversations part", () => {
	expect(partAt(branches, 1, 2)).toBe(1);
	expect(partAt(branches, 2, 3)).toBe(1);
	expect(partAt(branches, 1, 4)).toBe(0);
	expect(partAt(branches, 5, 3)).toBe(1);
	expect(partAt(branches, 5, 1)).toBe(2);
	expect(partAt(branches, 3, 3)).toBe(Number.POSITIVE_INFINITY);
});

test("counts the versions of each message on the current branch", () => {
	expect(branchPoints(branches, 1, 3)).toEqual([
		{ index: 0, count: 2 },
		{ index: 0, count: 3 },
		{ index: 0, count: 2 },
	]);
	expect(branchPoints(branches, 3, 2)).toEqual([
		{ index: 0, count: 2 },
		{ index: 2, count: 3 },
	]);
	expect(branchPoints(branches, 4, 1)).toEqual([{ index: 1, count: 2 }]);
	expect(branchPoints(undefined, 1, 2)).toBeUndefined();
});

test("moves to the newest branch of the neighbouring version", () => {
	// Message 1 has three versions: {1, 5}, {2}, {3}.
	expect(neighbour(branches, 3, 1, -1)).toBe(2);
	expect(neighbour(branches, 2, 1, -1)).toBe(5);
	expect(neighbour(branches, 1, 1, 1)).toBe(2);
	expect(neighbour(branches, 3, 1, 1)).toBeUndefined();
	// Message 0: {1, 2, 3, 5} and {4}.
	expect(neighbour(branches, 4, 0, -1)).toBe(5);
});
