import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import type { SearchMatch } from "@argonium/shared";
import { RequestError } from "../server.ts";
import { findRipgrep } from "./find-files.ts";

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
const MAX_SNIPPET_CHARS = 240;
// rg prints the whole line for every match; cap it so a minified file cannot flood the result.
const MAX_COLUMNS = 500;

function expandRoot(root: string): string {
	const trimmed = root.trim();
	if (trimmed === "~") return homedir();
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return join(homedir(), trimmed.slice(2));
	if (!isAbsolute(trimmed)) throw new RequestError("bad_request", "root must be an absolute path");
	return resolve(trimmed);
}

export async function searchFiles(
	home: string,
	params: { root: string; query: string; caseSensitive?: boolean; regex?: boolean; limit?: number },
): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
	const query = params.query;
	if (!query?.trim()) {
		throw new RequestError("bad_request", "query must not be empty");
	}
	const root = expandRoot(params.root);
	try {
		const info = await stat(root);
		if (!info.isDirectory()) throw new RequestError("bad_request", "root must be a directory");
	} catch (error) {
		if (error instanceof RequestError) throw error;
		throw new RequestError("not_found", `Directory not found: ${root}`);
	}

	const rg = findRipgrep(home);
	if (!rg) {
		throw new RequestError("internal", "ripgrep (rg) is not available on this gateway");
	}

	const limit = Math.max(1, Math.min(MAX_LIMIT, params.limit ?? DEFAULT_LIMIT));
	const args = [
		"--vimgrep",
		"--no-heading",
		"--color=never",
		"--no-require-git",
		`--max-columns=${MAX_COLUMNS}`,
		"--max-columns-preview",
		"--glob",
		"!.git",
	];
	if (!params.regex) args.push("--fixed-strings");
	if (!params.caseSensitive) args.push("--ignore-case");
	args.push("--", query, ".");

	const child = spawn(rg, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk) => {
		stderr += chunk;
	});

	// Settles to the exit code or the spawn error; never rejects, so nothing goes unhandled while stdout is read.
	const done = new Promise<number | null | Error>((resolveDone) => {
		child.once("error", resolveDone);
		child.once("close", resolveDone);
	});

	const matches: SearchMatch[] = [];
	let truncated = false;
	for await (const rawLine of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
		const m = /^(.+?):(\d+):(\d+):(.*)$/.exec(rawLine);
		if (!m) continue;
		if (matches.length >= limit) {
			truncated = true;
			child.kill();
			break;
		}
		const rel = m[1]!
			.replace(/^\.[\\/]/, "")
			.split(sep)
			.join("/");
		const line = Number(m[2]);
		const column = Number(m[3]);
		const text = m[4]!.length > MAX_SNIPPET_CHARS ? `${m[4]!.slice(0, MAX_SNIPPET_CHARS)}…` : m[4]!;
		matches.push({ path: rel, line, column, text });
	}

	const code = await done;
	if (code instanceof Error) throw new RequestError("internal", `Could not run rg: ${code.message}`);
	// Exit code 2 also covers partial failures (an unreadable file or directory): keep the matches found.
	if (!truncated && code !== 0 && code !== 1 && matches.length === 0) {
		throw new RequestError("bad_request", stderr.trim() || `rg exited with code ${code}`);
	}
	return { matches, truncated };
}
