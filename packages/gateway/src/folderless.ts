import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync } from "node:fs";
import { lstat, opendir, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { SessionRecord } from "./engine.ts";
import { canonical, protectedPaths, within } from "./exec/policy.ts";
import { RequestError } from "./server.ts";

// Never put a working directory inside the gateway's private data. The sandbox must deny that entire tree.
export const defaultChatRoot = (home: string) => `${resolve(home)}-chats`;

type Sessions = Record<string, SessionRecord>;

export function checkProjectPath(path: string, sessions: Sessions) {
	const target = canonical(path);
	if (Object.values(sessions).some((s) => s.folderless && !s.deleted && !s.parent && within(target, s.cwd)))
		throw new RequestError("bad_request", "Move files out of the session folder before using it as a project.");
}

export function chatRoot(home: string, configured: unknown, sessions: Sessions) {
	if (configured != null && typeof configured !== "string")
		throw new RequestError("bad_request", "Expected a directory on the gateway.");
	const path = configured?.trim() || defaultChatRoot(home);
	if (!isAbsolute(path) || path.includes("\0"))
		throw new RequestError("bad_request", "Choose an absolute path on the gateway.");
	const root = canonical(path);
	if (protectedPaths(home).some((deny) => within(root, canonical(deny))))
		throw new RequestError("bad_request", "Choose a folder outside the gateway data and credential directories.");
	checkProjectPath(root, sessions);
	mkdirSync(root, { recursive: true, mode: 0o700 });
	return realpathSync(root);
}

// Bind cleanup to the directory we created, not to a configurable parent or a client-supplied path.
function identity(cwd: string) {
	const stat = lstatSync(cwd, { bigint: true });
	if (!stat.isDirectory() || realpathSync(cwd) !== cwd)
		throw new RequestError("conflict", "The session directory was replaced.");
	return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

export function createChatFolder(root: string) {
	const cwd = mkdtempSync(join(root, "chat-"));
	return { cwd, folderless: identity(cwd) };
}

type ChatFolder = Pick<SessionRecord, "folderless" | "cwd" | "parent">;

function verify(record: ChatFolder) {
	if (!record.folderless || record.parent || record.folderless !== identity(record.cwd))
		throw new RequestError("conflict", "Cannot verify the original session directory.");
}

export function sharedWith(sessions: Sessions, id: string, cwd: string) {
	return Object.entries(sessions).filter(
		([other, record]) => other !== id && !record.parent && !record.deleted && record.cwd === cwd,
	).length;
}

/** Count links as entries, never their targets. Bound work even for a directory full of empty directories. */
export async function folderInfo(record: SessionRecord, sharedWith: number) {
	const info = { dir: record.cwd, files: 0, bytes: 0, sharedWith };
	try {
		verify(record);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...info, empty: true as const };
		throw error;
	}
	if (sharedWith) return info;
	const pending = [record.cwd];
	let entries = 0;
	while (pending.length) {
		const dir = pending.pop()!;
		let handle: Awaited<ReturnType<typeof opendir>>;
		try {
			handle = await opendir(dir);
		} catch (error) {
			if (["EACCES", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
			throw error;
		}
		for await (const entry of handle) {
			if (++entries > 5000) return { ...info, truncated: true as const };
			const path = join(dir, entry.name);
			let stat: Awaited<ReturnType<typeof lstat>>;
			try {
				stat = await lstat(path);
			} catch (error) {
				if (["EACCES", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
				throw error;
			}
			if (stat.isDirectory()) pending.push(path);
			else {
				info.files++;
				info.bytes += stat.size;
			}
		}
	}
	return entries ? info : { ...info, empty: true as const };
}

/** Without explicit consent only rmdir is safe, even if a preview just showed zero files. */
export async function removeChatFolder(record: ChatFolder, deleteFiles: boolean) {
	try {
		verify(record);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	if (deleteFiles) return rm(record.cwd, { recursive: true });
	try {
		rmdirSync(record.cwd);
	} catch (error) {
		if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
	}
}
