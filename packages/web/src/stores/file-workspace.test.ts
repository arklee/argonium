import { beforeEach, expect, it } from "vitest";
import { fileWorkspace, useFileWorkspace } from "./file-workspace";

const cwd = "/repo";
beforeEach(() => {
	useFileWorkspace.setState(useFileWorkspace.getInitialState(), true);
});

function files() {
	return fileWorkspace(useFileWorkspace.getState(), cwd).files;
}

it("follows a tab opened by a relative target through rename and delete", () => {
	const store = useFileWorkspace.getState();
	store.openFile(cwd, { target: "src/a.ts:12", cwd });
	const key = files()[0]!.key;
	// What fs.readFile reported when the tab was shown.
	store.setResolved(cwd, key, "/repo/src/a.ts");

	store.pathMoved(cwd, "/repo/src", "/repo/lib");
	const moved = files()[0]!;
	expect(moved).toMatchObject({ target: "/repo/lib/a.ts", resolved: "/repo/lib/a.ts" });
	expect(fileWorkspace(useFileWorkspace.getState(), cwd).active).toBe(moved.key);

	store.pathRemoved(cwd, "/repo/lib/a.ts");
	expect(files()).toEqual([]);
	expect(fileWorkspace(useFileWorkspace.getState(), cwd).active).toBeUndefined();
});

it("keeps the resolved path when the same target is opened again", () => {
	const store = useFileWorkspace.getState();
	store.openFile(cwd, { target: "src/a.ts", cwd });
	store.setResolved(cwd, files()[0]!.key, "/repo/src/a.ts");
	store.openFile(cwd, { target: "src/a.ts", cwd });
	expect(files()[0]!.resolved).toBe("/repo/src/a.ts");
});

it("reuses ordinary absolute targets between tree and chat in either order", () => {
	const store = useFileWorkspace.getState();
	const target = "/repo/a.ts";
	store.openFile(cwd, { target, cwd, literal: true, resolved: target });
	const key = files()[0]!.key;
	store.openFile(cwd, { target, cwd });
	expect(files()).toMatchObject([{ key, resolved: target }]);
	store.openFile(cwd, { target, cwd, literal: true });
	expect(files()).toMatchObject([{ key, resolved: target }]);
});

it("distinguishes exact names while reusing an anchored link across line changes and renames", () => {
	const store = useFileWorkspace.getState();
	const path = "/repo/a.md";
	const target = `${path}:12`;
	store.openFile(cwd, { target, cwd, literal: true, resolved: target });
	store.openFile(cwd, { target, cwd, resolved: path });
	store.openFile(cwd, { target: `${path}:34`, cwd, resolved: path, preview: false });
	expect(files()).toHaveLength(2);
	expect(files()[1]?.target).toBe("/repo/a.md:34");
	const moved = "/repo/b.md:42";
	store.pathMoved(cwd, path, moved);
	expect(files()).toMatchObject([
		{ target, resolved: target, literal: true },
		{ target: moved, resolved: moved, literal: true, preview: false },
	]);
	expect(fileWorkspace(useFileWorkspace.getState(), cwd).active).toBe(files()[1]?.key);
});

it("leaves unrelated tabs alone", () => {
	const store = useFileWorkspace.getState();
	store.openFile(cwd, { target: "/repo/src-other/b.ts", cwd });
	store.pathMoved(cwd, "/repo/src", "/repo/lib");
	store.pathRemoved(cwd, "/repo/src");
	expect(files().map((f) => f.target)).toEqual(["/repo/src-other/b.ts"]);
});

it("reorders open file tabs", () => {
	const store = useFileWorkspace.getState();
	store.openFile(cwd, { target: "a.ts", cwd });
	store.openFile(cwd, { target: "b.ts", cwd });
	store.openFile(cwd, { target: "c.ts", cwd });
	const [a, b, c] = files();

	store.reorderFile(cwd, a!.key, c!.key);
	expect(files().map((f) => f.target)).toEqual(["b.ts", "c.ts", "a.ts"]);

	store.reorderFile(cwd, c!.key, b!.key);
	expect(files().map((f) => f.target)).toEqual(["c.ts", "b.ts", "a.ts"]);

	store.reorderFile(cwd, a!.key, "missing");
	expect(files().map((f) => f.target)).toEqual(["c.ts", "b.ts", "a.ts"]);
});
