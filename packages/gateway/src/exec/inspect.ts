// When a restricted shell cannot be offered, keep basic local discovery available without spawning a program.
import { lstat, opendir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { canonical, canRead, type ExecPolicy, within } from "./policy.ts";

const skip = new Set(["node_modules", ".git"]);
export async function inspect(
	policy: ExecPolicy,
	kind: "ls" | "find" | "grep",
	path = ".",
	query = "",
	signal?: AbortSignal,
) {
	const root = canonical(resolve(policy.cwd, path));
	if (!within(root, policy.cwd) || !canRead(policy, root))
		throw new Error("Choose a readable directory inside the workspace.");
	const dirs = [root];
	const hits: string[] = [];
	let entries = 0,
		bytes = 0;
	while (dirs.length) {
		const dir = dirs.pop()!;
		if (canonical(dir) !== dir || !canRead(policy, dir)) continue;
		const handle = await opendir(dir).catch((error) => {
			if (dir === root) throw error;
			return undefined;
		});
		if (!handle) continue;
		for await (const entry of handle) {
			signal?.throwIfAborted();
			if (++entries > 10000 || hits.length >= 100 || bytes > 16 * 1024 * 1024)
				return [...hits, "[limit reached, narrow the search]"].join("\n");
			if (!entry.isDirectory() && !entry.isFile()) continue;
			const file = join(dir, entry.name);
			if (!canRead(policy, file) || canonical(file) !== file) continue;
			const name = relative(policy.cwd, file);
			if (kind === "ls") hits.push(name + (entry.isDirectory() ? "/" : ""));
			else if (entry.isDirectory()) {
				if (!skip.has(entry.name)) dirs.push(file);
			} else if (kind === "find") {
				if (name.includes(query)) hits.push(name);
			} else {
				const info = await lstat(file).catch(() => undefined);
				if (!info?.isFile() || info.size > 512 * 1024) continue;
				bytes += info.size;
				const text = await readFile(file, "utf8").catch(() => "");
				if (text.includes("\0")) continue;
				let line = 0;
				for (const value of text.split(/\r?\n/)) {
					line++;
					if (value.includes(query)) hits.push(`${name}:${line}: ${value.slice(0, 300)}`);
					if (hits.length >= 100) return [...hits, "[limit reached, narrow the search]"].join("\n");
				}
			}
		}
	}
	return hits.join("\n") || "(no results)";
}

export function inspectionTools(policy: (conversationId: unknown) => ExecPolicy) {
	const path = opt(str({ description: "Directory within the workspace, default ." }));
	return (["ls", "find", "grep"] as const).map((name) =>
		defineTool({
			name,
			description:
				name === "ls"
					? "List a workspace directory."
					: name === "find"
						? "Find workspace files by literal path substring."
						: "Search workspace text files up to 512 KiB for a literal substring.",
			parameters: obj({
				path,
				query: opt(str({ minLength: 1, description: "Required literal substring for find and grep." })),
			}),
			async execute(args, api, ctx) {
				if (name !== "ls" && !args.query) throw new Error("Supply a query.");
				const text = await inspect(policy(api.conversationId), name, args.path, args.query, ctx.abortSignal);
				return { output: [{ type: "text" as const, text }] };
			},
		}),
	);
}
