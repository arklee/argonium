import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { derive, joinBom, parse } from "../vendor/opencode-patch/src/patch.ts";
import { canonical } from "./exec/policy.ts";

export const PATCH = "apply_patch";

/** Syntax only. Never read patch targets until the whole list has passed the file gate. */
export function parsePatch(args: unknown) {
	const input = (args as { input?: unknown })?.input;
	if (typeof input !== "string" || input.includes("\0")) throw new Error("Expected a text patch in input.");
	const result = parse(input);
	if (result._tag === "Failure") throw result.failure;
	if (!result.success.length) throw new Error("Empty patch.");
	return result.success;
}

export function patchFiles(args: unknown) {
	return parsePatch(args).map((hunk) => {
		const movePath = hunk.type === "update" ? hunk.movePath : undefined;
		return { path: hunk.path, op: movePath ? ("move" as const) : hunk.type, ...(movePath && { movePath }) };
	});
}

/** Resolve exactly the same literal filenames for admission and execution. Include both endpoints of moves. */
export function patchOperation(args: unknown, cwd: string) {
	const files = patchFiles(args);
	const paths = files
		.flatMap(({ path, movePath }) => (movePath ? [path, movePath] : [path]))
		.map((path) => resolve(cwd, path));
	return {
		kind: "change" as const,
		paths,
		planEligible: files.length === 1 && ["add", "update"].includes(files[0]!.op),
	};
}

// Plan all edits before the first write. Keep synchronous gateway work bounded, including diff generation.
export function planPatch(args: unknown, cwd: string) {
	let remaining = 4 * 1024 * 1024;
	const targets = new Set<string>();
	const directories = new Set<string>();
	return parsePatch(args).map((hunk) => {
		const path = resolve(cwd, hunk.path);
		const dest = hunk.type === "update" && hunk.movePath ? resolve(cwd, hunk.movePath) : undefined;
		for (const name of dest ? [path, dest] : [path]) {
			const resolved = canonical(name);
			const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
			if (targets.has(key)) throw new Error(`Use one file header per path: ${name}`);
			// A missing path can't be both a new file and a parent directory, in either hunk order.
			if (directories.has(key)) throw new Error(`Patch needs a directory here: ${name}`);
			for (let parent = dirname(key); !directories.has(parent); parent = dirname(parent)) {
				if (targets.has(parent)) throw new Error(`Patch needs a directory here: ${parent}`);
				directories.add(parent);
			}
			targets.add(key);
		}
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (hunk.type === "add" ? !!stat : !stat?.isFile())
			throw new Error(hunk.type === "add" ? `File already exists: ${path}` : `Expected a regular file: ${path}`);
		if (dest && lstatSync(dest, { throwIfNoEntry: false })) throw new Error(`Move destination exists: ${dest}`);
		remaining -= stat?.size ?? 0;
		if (remaining < 0) throw new Error("Patch too large. Split it into smaller changes.");
		const bytes = stat ? readFileSync(path) : Buffer.alloc(0);
		const before = bytes.toString("utf8");
		if (before.includes("\0") || !Buffer.from(before).equals(bytes)) throw new Error(`Not a UTF-8 text file: ${path}`);
		let after = "";
		if (hunk.type === "add") after = hunk.contents;
		if (hunk.type === "update") {
			const update = derive(hunk.path, hunk.chunks, before.replace(/\r\n/g, "\n"));
			after = hunk.chunks.length
				? joinBom(before.includes("\r\n") ? update.content.replace(/\n/g, "\r\n") : update.content, update.bom)
				: before;
		}
		remaining -= Buffer.byteLength(after);
		if (remaining < 0) throw new Error("Patch too large. Split it into smaller changes.");
		return { hunk, path, dest, before, after, mode: stat?.mode };
	});
}

export type PatchPlan = ReturnType<typeof planPatch>;

export function applyPlan(plan: PatchPlan) {
	const done: string[] = [];
	try {
		for (const { hunk, path, dest, after, mode } of plan) {
			if (hunk.type !== "delete") {
				const target = dest ?? path;
				mkdirSync(dirname(target), { recursive: true });
				writeFileSync(target, after, { flag: dest || hunk.type === "add" ? "wx" : "w", mode });
				done.push(target);
			}
			if (dest || hunk.type === "delete") {
				unlinkSync(path);
				done.push(path);
			}
		}
	} catch (error) {
		throw new Error(`${error}. Already changed: ${done.join(", ") || "none"}`);
	}
	return done;
}
