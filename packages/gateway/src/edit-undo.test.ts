import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, beforeEach, expect, test } from "vitest";
import { EditUndo } from "./edit-undo.ts";

let root: string;
let cwd: string;
let history: EditUndo;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "argonium-edit-")));
	cwd = join(root, "project");
	mkdirSync(cwd);
	history = new EditUndo();
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

async function edit(callId: string, path: string, oldText: string, newText: string) {
	const tool = history.tool(() => cwd);
	await tool.execute(
		{ path, edits: [{ oldText, newText }] },
		{ env: new NodeExecutionEnv({ cwd }), conversationId: 1, callId } as never,
		BACKGROUND_CONTEXT,
	);
	return history.get("1", callId)?.undoId;
}

test("reverses consecutive edits in actual execution order and retains the original diffs", async () => {
	const path = join(cwd, "a.txt");
	const original = "\ufeff第一行\r\nbefore\r\nlast";
	writeFileSync(path, original);
	const first = await edit("a", "a.txt", "before", "middle");
	const second = await edit("b", "a.txt", "middle", "改完");
	expect(first).toBeTruthy();
	expect(second).toBeTruthy();
	const ids = [second!, first!];
	expect(() => history.undo("2", cwd, ids)).toThrow();
	expect(() => history.undo("1", cwd, [first!, "bogus"])).toThrow();
	expect(history.undo("1", cwd, ids)).toEqual({ restored: [path], skipped: [] });
	expect(readFileSync(path, "utf8")).toBe(original);
	expect(history.get("1", "a")).toMatchObject({ undone: true, diff: expect.stringContaining("middle") });
	expect(history.get("1", "a")?.undoId).toBeUndefined();
	expect(() => history.undo("1", cwd, ids)).toThrow();
});

test("skips later changes, replacements, and removals while still undoing other files", async () => {
	const ids: string[] = [];
	for (const file of ["a", "b", "c", "d"]) {
		writeFileSync(join(cwd, file), "before");
		ids.push((await edit(file, file, "before", "after"))!);
	}
	writeFileSync(join(cwd, "a"), "external");
	unlinkSync(join(cwd, "b"));
	writeFileSync(join(cwd, "b"), "after");
	unlinkSync(join(cwd, "c"));
	expect(history.undo("1", cwd, ids)).toEqual({ restored: [join(cwd, "d")], skipped: ["a", "b", "c"] });
	expect(readFileSync(join(cwd, "a"), "utf8")).toBe("external");
	expect(readFileSync(join(cwd, "b"), "utf8")).toBe("after");
	expect(readFileSync(join(cwd, "d"), "utf8")).toBe("before");
});

test("will not cross an intervening write or another edit omitted by the caller", async () => {
	const file = join(cwd, "a");
	writeFileSync(file, "before");
	const a = await edit("1", "a", "before", "middle");
	writeFileSync(file, "independent");
	const b = await edit("2", "a", "independent", "after");
	expect(history.undo("1", cwd, [a!, b!]).skipped).toEqual(["a"]);
	expect(readFileSync(file, "utf8")).toBe("after");
	expect(history.undo("1", cwd, [b!]).restored).toEqual([file]);
	expect(readFileSync(file, "utf8")).toBe("independent");
});

test("does not track edits outside the project or through symbolic links", async () => {
	const file = join(root, "other");
	writeFileSync(file, "before");
	expect(await edit("a", file, "before", "after")).toBeUndefined();
	symlinkSync(file, join(cwd, "link"));
	expect(await edit("b", "link", "after", "last")).toBeUndefined();
	expect(readFileSync(file, "utf8")).toBe("last");
});
