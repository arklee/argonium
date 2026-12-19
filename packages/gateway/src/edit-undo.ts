import { createHash, randomUUID } from "node:crypto";
import {
	accessSync,
	chmodSync,
	constants,
	lstatSync,
	readFileSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { FileDiff } from "@argonium/shared";
import { createEditTool } from "@earendil-works/pi-durable/tools";
import { within } from "./exec/policy.ts";
import { RequestError } from "./server.ts";

const MAX_FILE = 1024 * 1024;
const MAX_BYTES = 16 * MAX_FILE;
const MAX_EDITS = 128;

interface Edit {
	key: string;
	path: string;
	inverse: ReturnType<typeof inverseEdit>;
	from: string;
	to: string;
	diff: FileDiff;
}

// Retain only the replaced span. Work in bytes to preserve BOM, CRLF and the final newline exactly.
function inverseEdit(before: Buffer, after: Buffer) {
	const end = Math.min(before.length, after.length);
	let start = 0;
	let tail = 0;
	while (start < end && before[start] === after[start]) start++;
	while (tail < end - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
	return { start, end: after.length - tail, bytes: Buffer.from(before.subarray(start, before.length - tail)) };
}

// A new inode, a rewrite (even of the same bytes) or a link invalidates the record.
function readVersion(path: string, expected?: Buffer) {
	const stat = lstatSync(path, { bigint: true });
	if (!stat.isFile() || stat.nlink !== 1n || stat.size > MAX_FILE || realpathSync(path) !== path) return;
	const bytes = readFileSync(path);
	if (expected && !bytes.equals(expected)) return;
	return {
		bytes,
		stamp: [stat.dev, stat.ino, stat.ctimeNs, createHash("sha256").update(bytes).digest("hex")].join(":"),
	};
}

function localPath(cwd: string, target: string) {
	const root = realpathSync(cwd);
	const path = within(target, root) ? target : resolve(root, relative(cwd, target));
	if (!within(path, root) || relative(root, path).split(sep).includes(".git") || realpathSync(target) !== path) return;
	return path;
}

/** Short-lived undo for successful edit calls. The client only receives opaque ids and display diffs. */
export class EditUndo {
	private readonly records = new Map<string, Edit>();
	private bytes = 0;

	get(conversation: string, callId: string, index = 0) {
		return this.records.get(`${conversation}:${index}:${callId}`)?.diff;
	}

	private remember(edit: Edit) {
		const previous = this.records.get(edit.key);
		if (previous) {
			this.records.delete(previous.key);
			this.bytes -= previous.inverse.bytes.length + Buffer.byteLength(previous.diff.diff);
		}
		this.records.set(edit.key, edit);
		this.bytes += edit.inverse.bytes.length + Buffer.byteLength(edit.diff.diff);
		while (this.bytes > MAX_BYTES || this.records.size > MAX_EDITS) {
			const oldest = this.records.values().next().value!;
			this.records.delete(oldest.key);
			this.bytes -= oldest.inverse.bytes.length + Buffer.byteLength(oldest.diff.diff);
		}
	}

	/** Verify the actual bytes before and after an in-place text update. Never use a preview as a backup. */
	capture(cwd: string, target: string, before: string, after: string) {
		if (
			before === after ||
			before.includes("\0") ||
			after.includes("\0") ||
			Buffer.byteLength(before) > MAX_FILE ||
			Buffer.byteLength(after) > MAX_FILE
		)
			return;
		try {
			const path = localPath(cwd, target);
			if (!path) return;
			const original = Buffer.from(before);
			const from = readVersion(path, original)?.stamp;
			if (!from) return;
			return (conversation: unknown, callId: string, diff: FileDiff, index = 0) => {
				try {
					const updated = Buffer.from(after);
					const to = readVersion(path, updated)?.stamp;
					if (to)
						this.remember({
							path,
							from,
							to,
							inverse: inverseEdit(original, updated),
							key: `${conversation}:${index}:${callId}`,
							diff: { ...diff, undoId: randomUUID() },
						});
				} catch {
					// An external writer may have replaced the file already.
				}
			};
		} catch {
			// If we cannot verify the baseline, the underlying tool still runs normally.
		}
	}

	/** Observe Pi's actual read and write inside its per-file queue, after approval. Never use a preview as a backup. */
	tool(cwdOf: (conversation: unknown) => string): ReturnType<typeof createEditTool> {
		const tool = createEditTool();
		return {
			...tool,
			execute: async (args, api, context) => {
				const env = api.env;
				if (!env) return tool.execute(args, api, context);
				const observed: typeof env = Object.create(env);
				let before: string | undefined;
				let capture: ReturnType<EditUndo["capture"]>;
				observed.readTextFile = async (path, ctx) => {
					const result = await env.readTextFile(path, ctx);
					if (result.ok) before = result.value;
					return result;
				};
				observed.writeFile = async (target, content, ctx) => {
					if (before !== undefined && typeof content === "string")
						capture = this.capture(cwdOf(api.conversationId), target, before, content);
					return env.writeFile(target, content, ctx);
				};
				const result = await tool.execute(args, { ...api, env: observed }, context);
				if (!result.isError && result.details?.diff)
					capture?.(api.conversationId, api.callId, { path: args.path, diff: result.details.diff });
				return result;
			},
		};
	}

	/** Resolve paths and execution order exclusively from gateway records. One atomic replacement per file. */
	undo(conversation: string, cwd: string, ids: string[]) {
		if (!Array.isArray(ids) || !ids.length || ids.length > MAX_EDITS || ids.some((id) => typeof id !== "string"))
			throw new RequestError("bad_request", "Expected edit ids");
		const pending = new Set(ids);
		const groups = new Map<string, Edit[]>();
		for (const record of this.records.values()) {
			if (!record.key.startsWith(`${conversation}:`) || !record.diff.undoId || !pending.delete(record.diff.undoId))
				continue;
			const chain = groups.get(record.path) ?? [];
			chain.push(record);
			groups.set(record.path, chain);
		}
		if (pending.size) throw new RequestError("conflict", "Edit no longer available");
		const restored: string[] = [];
		const skipped: string[] = [];
		for (const [path, chain] of groups) {
			const first = chain[0]!;
			const last = chain.at(-1)!;
			let temp: string | undefined;
			try {
				const current = localPath(cwd, path) === path ? readVersion(path) : undefined;
				if (chain.some((e, i) => i > 0 && chain[i - 1]!.to !== e.from) || current?.stamp !== last.to) {
					skipped.push(first.diff.path);
					continue;
				}
				accessSync(path, constants.W_OK);
				let content: Buffer = current.bytes;
				for (const { inverse } of chain.reverse()) {
					content = Buffer.concat([content.subarray(0, inverse.start), inverse.bytes, content.subarray(inverse.end)]);
				}
				const candidate = join(dirname(path), `.argonium-undo-${randomUUID()}.tmp`);
				writeFileSync(candidate, content, { flag: "wx", mode: 0o600 });
				temp = candidate;
				chmodSync(temp, lstatSync(path).mode & 0o777);
				if (readVersion(path)?.stamp !== last.to) {
					skipped.push(first.diff.path);
					continue;
				}
				renameSync(temp, path);
				temp = undefined;
				for (const record of chain) {
					this.bytes -= record.inverse.bytes.length;
					record.inverse.bytes = Buffer.alloc(0);
					record.diff = { path: record.diff.path, diff: record.diff.diff, undone: true };
				}
				restored.push(path);
			} catch {
				skipped.push(first.diff.path);
			} finally {
				if (temp) {
					try {
						unlinkSync(temp);
					} catch {
						// Best effort if the directory disappeared.
					}
				}
			}
		}
		return { restored, skipped };
	}
}
