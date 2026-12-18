import { expect, it } from "vitest";
import type { DiffComment } from "@/stores/review-comments";
import { commentLocation } from "./review-history";

const first = { path: "src/retry.ts", diff: "-1 original\n+1 draft" };
const second = { path: first.path, diff: "-1 draft\n+1 final" };
const files = [{ path: first.path, diff: "-1 original\n+1 final", combined: true, parts: [first, second] }];
const history = [{ key: "turn:t", number: 2, prompt: "retry", files }];
const comment: DiffComment = {
	source: "diff",
	id: "note",
	cwd: "/project",
	path: "/project/src/retry.ts",
	diffKey: "key",
	label: "Turn 2",
	body: "Check this",
	rows: [{ kind: "add", line: 1, text: "final" }],
	turn: { key: "turn:t", step: 1, index: 1 },
};

it("locates the specific step of a repeated edit without using a working-tree line number", () => {
	expect(commentLocation("/project", comment, history)).toEqual({
		turnId: "t",
		changes: files,
		path: first.path,
		focus: { id: "note", step: 1, index: 1 },
	});
});

it("does not navigate to a different workspace, missing branch or absent step", () => {
	expect(commentLocation("/other", comment, history)).toBeUndefined();
	expect(commentLocation("/project", comment, [])).toBeUndefined();
	expect(commentLocation("/project", comment, [{ ...history[0]!, files: [first] }])).toBeUndefined();
	expect(commentLocation("/project", { ...comment, turn: undefined }, history)).toBeUndefined();
});
