import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import type { FoundFile } from "@argonium/shared";
import { RequestError } from "../server.ts";
import { compareItemScores, type Item, type ItemScore, prepareQuery, scoreItemFuzzy } from "./fuzzy-scorer.ts";

const MAX_FILES = 200_000;
const TTL = 30_000;
type Listing = { paths: string[]; truncated: boolean };
type Entry = { listing?: Listing; expires: number; pending?: Promise<Listing> };

/**
 * Where rg and fd are looked for, in order: the gateway home, the desktop's bundled copies, PATH, then the copies pi
 * downloads for itself (`~/.pi/agent/bin`), which a machine that ran pi already has.
 */
export function toolDirs(home: string): string[] {
	return [
		join(home, "bin"),
		process.env.ARGONIUM_BUNDLED_TOOLS,
		...(process.env.PATH ?? "").split(delimiter),
		join(homedir(), ".pi", "agent", "bin"),
	]
		.filter((dir): dir is string => !!dir)
		.map((dir) => dir.replace(/^"(.*)"$/, "$1"));
}

export function findRipgrep(home: string): string | undefined {
	const name = process.platform === "win32" ? "rg.exe" : "rg";
	return toolDirs(home)
		.map((dir) => join(dir, name))
		.find(existsSync);
}

export class FileFinder {
	private readonly cache = new Map<string, Entry>();
	constructor(private readonly home: string) {}
	invalidate(paths: string[]): void {
		for (const root of this.cache.keys())
			if (
				paths.some((path) => {
					const rel = relative(root, path);
					return !rel || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
				})
			)
				this.cache.delete(root);
	}
	private async list(root: string): Promise<Listing> {
		const rg = findRipgrep(this.home);
		if (!rg) return this.walk(root);
		try {
			const child = spawn(rg, ["--files", "--no-require-git", "--glob", "!.git"], {
				cwd: root,
				stdio: ["ignore", "pipe", "pipe"],
			});
			let stderr = "";
			child.stderr.setEncoding("utf8");
			child.stderr.on("data", (chunk) => {
				stderr += chunk;
			});
			const done = new Promise<number | null>((resolveDone, reject) => {
				child.once("error", reject);
				child.once("close", resolveDone);
			});
			const paths: string[] = [];
			let truncated = false;
			for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
				if (paths.length === MAX_FILES) {
					truncated = true;
					child.kill();
					break;
				}
				paths.push(line.split(sep).join("/"));
			}
			const code = await done;
			if (!truncated && code !== 0 && code !== 1) throw new Error(stderr || `rg exited with code ${code}`);
			return { paths, truncated };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return this.walk(root);
			throw error;
		}
	}
	private async walk(root: string): Promise<Listing> {
		const paths: string[] = [],
			dirs = [""];
		while (dirs.length) {
			const dir = dirs.pop()!;
			for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
				if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
				const path = dir ? `${dir}/${entry.name}` : entry.name;
				if (entry.isDirectory()) dirs.push(path);
				else if (entry.isFile() || entry.isSymbolicLink()) {
					if (paths.length === MAX_FILES) return { paths, truncated: true };
					paths.push(path);
				}
			}
		}
		return { paths, truncated: false };
	}
	private getListing(root: string): Promise<Listing> {
		const old = this.cache.get(root);
		if (old?.pending) return old.listing ? Promise.resolve(old.listing) : old.pending;
		if (old?.listing && old.expires > Date.now()) return Promise.resolve(old.listing);
		const entry: Entry = { expires: 0, listing: old?.listing };
		entry.pending = this.list(root).then(
			(listing) => {
				if (this.cache.get(root) === entry) {
					entry.listing = listing;
					entry.expires = Date.now() + TTL;
					entry.pending = undefined;
				}
				return listing;
			},
			(error) => {
				if (this.cache.get(root) === entry) this.cache.delete(root);
				throw error;
			},
		);
		this.cache.set(root, entry);
		if (entry.listing) {
			void entry.pending.catch(() => {});
			return Promise.resolve(entry.listing);
		}
		return entry.pending;
	}
	async find(root: string, query: string, limit?: number): Promise<{ files: FoundFile[]; truncated?: boolean }> {
		if (typeof root !== "string" || !isAbsolute(root.replace(/^~(?=$|[/\\])/, homedir())))
			throw new RequestError("bad_request", "Root must be an absolute path");
		root = resolve(root.replace(/^~(?=$|[/\\])/, homedir()));
		if (typeof query !== "string") throw new RequestError("bad_request", "Query must be a string");
		let info: Awaited<ReturnType<typeof stat>>;
		try {
			info = await stat(root);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT")
				throw new RequestError("not_found", `Directory not found: ${root}`);
			throw error;
		}
		if (!info.isDirectory()) throw new RequestError("bad_request", `Not a directory: ${root}`);
		const prepared = prepareQuery(query);
		if (!prepared.normalized) return { files: [] };
		const listing = await this.getListing(root);
		const results: { item: Item; score: ItemScore }[] = [];
		for (const path of listing.paths) {
			const i = path.lastIndexOf("/");
			const item = { path, label: path.slice(i + 1), description: i < 0 ? "" : path.slice(0, i) };
			const score = scoreItemFuzzy(item, prepared);
			if (score.score) results.push({ item, score });
		}
		results.sort((a, b) => compareItemScores(a.item, b.item, a.score, b.score, prepared));
		const offsets = (matches: { start: number; end: number }[] | undefined) =>
			(matches ?? []).flatMap((m) => Array.from({ length: m.end - m.start }, (_, i) => m.start + i));
		const count =
			typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.floor(limit))) : 50;
		return {
			files: results.slice(0, count).map(({ item, score }) => ({
				path: join(root, ...item.path.split("/")),
				relative: item.path,
				name: basename(item.path),
				score: score.score,
				nameMatches: offsets(score.labelMatch),
				dirMatches: offsets(score.descriptionMatch),
			})),
			...(listing.truncated ? { truncated: true } : {}),
		};
	}
}
