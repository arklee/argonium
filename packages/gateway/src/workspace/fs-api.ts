/** Minimal file-system browsing for picking project folders. Runs on the gateway machine. */

import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
	chmod,
	cp,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { type DirEntry, type FileContent, type FileUnchanged, isValidFileName } from "@argonium/shared";
import { RequestError } from "../server.ts";
import { ignoredEntries } from "./git.ts";
import { resolveDisplayTarget } from "./path-target.ts";

export async function listDir(
	path: string | undefined,
	dirsOnly: boolean,
	tree = false,
	limit = 5000,
	includeHidden = false,
	includeIgnored = false,
	markRepos = false,
): Promise<{ path: string; parent?: string; entries: DirEntry[]; truncated?: boolean }> {
	const target = resolve(path && path.length > 0 ? path.replace(/^~(?=$|[/\\])/, homedir()) : homedir());
	const info = await stat(target);
	if (!info.isDirectory()) throw new Error(`Not a directory: ${target}`);
	const dirents = await readdir(target, { withFileTypes: true });
	const ignored = tree
		? await ignoredEntries(
				target,
				dirents.map((entry) => entry.name + (entry.isDirectory() ? "/" : "")),
			)
		: new Set<string>();
	const entries: DirEntry[] = [];
	for (const dirent of dirents) {
		if (
			tree
				? dirent.name === ".git" ||
					(!includeIgnored &&
						(dirent.name === "node_modules" || ignored.has(dirent.name + (dirent.isDirectory() ? "/" : ""))))
				: !includeHidden && dirent.name.startsWith(".")
		)
			continue;
		// A link to a folder is a folder to pick or open.
		const isDir =
			dirent.isDirectory() ||
			(dirent.isSymbolicLink() &&
				(await stat(join(target, dirent.name)).then(
					(linked) => linked.isDirectory(),
					() => false,
				)));
		if (dirsOnly && !isDir) continue;
		entries.push({
			name: dirent.name,
			path: join(target, dirent.name),
			isDir,
			...(dirent.isSymbolicLink() ? { isSymlink: true } : {}),
			...(tree && includeIgnored && ignored.has(dirent.name + (isDir ? "/" : "")) ? { ignored: true } : {}),
		});
	}
	entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
	if (markRepos) {
		await Promise.all(
			entries.slice(0, 2000).map(async (entry) => {
				if (entry.isDir && (await lstat(join(entry.path, ".git")).catch(() => undefined))) entry.isRepo = true;
			}),
		);
	}
	const parent = dirname(target);
	return {
		path: target,
		parent: parent !== target ? parent : undefined,
		entries: tree ? entries.slice(0, limit) : entries,
		...(tree && entries.length > limit ? { truncated: true } : {}),
	};
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Store a file the client uploaded (browsers cannot hand over paths) under `uploads/` in the gateway home, so
 * the agent can read it. Returns the gateway-side path. The name is reduced to a safe basename.
 */
export async function saveUpload(home: string, name: string, base64: string): Promise<{ path: string }> {
	const data = Buffer.from(base64, "base64");
	if (data.length > MAX_UPLOAD_BYTES) throw new Error(`File too large (max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB)`);
	const path = await uploadDestination(home, name);
	await writeFile(path, data, { mode: 0o600 });
	return { path };
}

/** Shared destination policy for whole-frame and chunked uploads. */
export async function uploadDestination(home: string, name: string): Promise<string> {
	const safeName = basename(name)
		.replace(/[^\w.\- ]+/g, "_")
		.slice(0, 120);
	const dir = join(home, "uploads", new Date().toISOString().slice(0, 10), randomUUID().slice(0, 8));
	await mkdir(dir, { recursive: true, mode: 0o700 });
	return join(dir, !safeName || safeName === "." || safeName === ".." ? "file" : safeName);
}

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_MIME_TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
};

/** Unlike a clicked link, an image in a reply would read a file without a user gesture. */
export async function readSessionImage(target: string, cwd: string | undefined) {
	const denied = new RequestError("bad_request", "Expected an image inside the session directory");
	if (!cwd || !isAbsolute(cwd)) throw denied;
	const { path } = resolveDisplayTarget(target, cwd);
	const inside = (root: string, file: string) => {
		if (!IMAGE_MIME_TYPES[extname(file).toLowerCase()]) return false;
		const rel = relative(root, file);
		return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
	};
	// Check before touching the path (including network shares), then again after resolving symlinks.
	if (!inside(cwd, path)) throw denied;
	const [root, file] = await Promise.all([realpath(cwd), realpath(path)]).catch(mapFsError);
	if (!inside(root, file)) throw denied;
	return readFileForDisplay(file, undefined, undefined, true);
}

/** Bounded reads for previews; paths and file IO belong exclusively to the gateway. */
export async function readFileForDisplay(target: string, cwd: string | undefined): Promise<FileContent>;
export async function readFileForDisplay(
	target: string,
	cwd: string | undefined,
	ifChanged?: { size: number; modifiedAt: number },
	literal?: boolean,
): Promise<FileContent | FileUnchanged>;
export async function readFileForDisplay(
	target: string,
	cwd: string | undefined,
	ifChanged?: { size: number; modifiedAt: number },
	literal = false,
): Promise<FileContent | FileUnchanged> {
	try {
		if (literal && (typeof target !== "string" || !isAbsolute(target)))
			throw new RequestError("bad_request", "Path must be absolute");
		const resolved = literal ? { path: target } : resolveDisplayTarget(target, cwd);
		const info = await stat(resolved.path);
		if (!info.isFile()) throw new RequestError("bad_request", `Not a regular file: ${resolved.path}`);
		const base = { ...resolved, size: info.size, modifiedAt: info.mtimeMs };
		if (ifChanged && ifChanged.size === info.size && ifChanged.modifiedAt === info.mtimeMs)
			return { path: resolved.path, size: info.size, modifiedAt: info.mtimeMs, unchanged: true };
		const mimeType = IMAGE_MIME_TYPES[extname(resolved.path).toLowerCase()];
		if (mimeType && info.size > MAX_IMAGE_BYTES) return { ...base, kind: "image" };
		const handle = await open(resolved.path, "r");
		try {
			// Read one extra byte for images, four for text (one complete UTF-8 character).
			const limit = mimeType ? MAX_IMAGE_BYTES + 1 : MAX_TEXT_BYTES + 4;
			const buffer = Buffer.alloc(Math.min(info.size + 1, limit));
			let length = 0;
			let eof = false;
			while (length < buffer.length) {
				const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
				if (bytesRead === 0) {
					eof = true;
					break;
				}
				length += bytesRead;
			}
			const bytes = buffer.subarray(0, length);
			if (mimeType) {
				return {
					...base,
					kind: "image",
					...(length <= MAX_IMAGE_BYTES ? { image: { mimeType, data: bytes.toString("base64") } } : {}),
				};
			}
			if (bytes.subarray(0, 8192).includes(0)) return { ...base, kind: "binary" };
			const truncated = length > MAX_TEXT_BYTES || info.size > MAX_TEXT_BYTES;
			let text: string;
			try {
				// Validate the lookahead too, but allow a pending character at a non-EOF read boundary.
				new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: !eof });
				text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, MAX_TEXT_BYTES), {
					stream: truncated,
				});
			} catch {
				return { ...base, kind: "binary" };
			}
			if (truncated) {
				const newline = text.lastIndexOf("\n");
				if (newline >= 0) text = text.slice(0, newline + 1);
			}
			return { ...base, kind: "text", text, ...(truncated ? { truncated: true } : { hash: sha256(bytes) }) };
		} finally {
			await handle.close();
		}
	} catch (error) {
		if (error instanceof RequestError) throw error;
		const code = (error as NodeJS.ErrnoException).code;
		throw new RequestError(
			code === "ENOENT" || code === "ENOTDIR" ? "not_found" : "bad_request",
			error instanceof Error ? error.message : String(error),
		);
	}
}

const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

function validateFsPath(target: string): string {
	if (!target || target.includes("\0")) {
		throw new RequestError("bad_request", "Invalid path");
	}
	const expanded = target.replace(/^~(?=$|[/\\])/, homedir());
	if (!isAbsolute(expanded) && !win32.isAbsolute(expanded))
		throw new RequestError("bad_request", "Path must be absolute");
	return isAbsolute(expanded) ? resolve(expanded) : win32.resolve(expanded);
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** Save through symlinks, preserving the target's mode and UTF-8 BOM. */
export async function writeTextFile(
	target: string,
	text: string,
	expected?: { size: number; modifiedAt: number; hash?: string },
	force = false,
): Promise<{ path: string; size: number; modifiedAt: number; hash: string }> {
	const path = validateFsPath(target);
	let bytes = Buffer.from(text, "utf8");
	if (bytes.length > MAX_TEXT_BYTES) throw new RequestError("bad_request", "Text exceeds 1 MiB");
	let temp: string | undefined;
	try {
		let realTarget: string;
		let exists = true;
		try {
			realTarget = await realpath(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !force) throw error;
			realTarget = join(await realpath(dirname(path)), basename(path));
			exists = false;
		}
		let mode: number | undefined;
		if (exists) {
			const info = await stat(realTarget);
			if (!info.isFile()) throw new RequestError("bad_request", `Not a regular file: ${path}`);
			const bom = Buffer.from([0xef, 0xbb, 0xbf]);
			let hasBom = false;
			if (expected && !force && expected.hash !== undefined) {
				if (info.size > MAX_TEXT_BYTES) {
					throw new RequestError("conflict", "File changed on disk since it was read");
				}
				const current = await readFile(realTarget);
				if (sha256(current) !== expected.hash) {
					throw new RequestError("conflict", "File changed on disk since it was read");
				}
				hasBom = current.subarray(0, 3).equals(bom);
			} else {
				if (expected && !force && (info.size !== expected.size || info.mtimeMs !== expected.modifiedAt)) {
					throw new RequestError("conflict", "File changed on disk since it was read");
				}
				const head = Buffer.alloc(3);
				const readHandle = await open(realTarget, "r");
				try {
					const { bytesRead } = await readHandle.read(head, 0, 3, 0);
					hasBom = bytesRead === 3 && head.equals(bom);
				} finally {
					await readHandle.close();
				}
			}
			if (hasBom && !bytes.subarray(0, 3).equals(bom)) {
				bytes = Buffer.concat([bom, bytes]);
				if (bytes.length > MAX_TEXT_BYTES) throw new RequestError("bad_request", "Text exceeds 1 MiB");
			}
			mode = info.mode;
		}
		const tempPath = join(dirname(realTarget), `.${basename(realTarget)}.argonium-${randomUUID().slice(0, 8)}.tmp`);
		const handle = await open(tempPath, "wx");
		temp = tempPath;
		try {
			await handle.writeFile(bytes);
		} finally {
			await handle.close();
		}
		if (mode !== undefined) await chmod(temp, mode);
		try {
			await rename(temp, realTarget);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (process.platform !== "win32" || (code !== "EPERM" && code !== "EBUSY")) throw error;
			await new Promise((resolve) => setTimeout(resolve, 50));
			await rename(temp, realTarget);
		}
		temp = undefined;
		const info = await stat(realTarget);
		return { path, size: info.size, modifiedAt: info.mtimeMs, hash: sha256(bytes) };
	} catch (error) {
		if (error instanceof RequestError) throw error;
		const code = (error as NodeJS.ErrnoException).code;
		throw new RequestError(
			code === "ENOENT" || code === "ENOTDIR" ? "not_found" : "bad_request",
			error instanceof Error ? error.message : String(error),
		);
	} finally {
		if (temp) await unlink(temp).catch(() => {});
	}
}

async function refuseProtectedPath(path: string): Promise<void> {
	const home = resolve(homedir());
	if (dirname(path) === path || path === home)
		throw new RequestError("bad_request", "Cannot move or delete root or home");
	const [targetReal, homeReal] = await Promise.all([
		realpath(path).catch(() => undefined),
		realpath(home).catch(() => undefined),
	]);
	if (targetReal && homeReal && targetReal === homeReal)
		throw new RequestError("bad_request", "Cannot move or delete home");
}

function mapFsError(error: unknown): never {
	if (error instanceof RequestError) throw error;
	const code = (error as NodeJS.ErrnoException).code;
	if (code === "ENOENT" || code === "ENOTDIR")
		throw new RequestError("not_found", error instanceof Error ? error.message : String(error));
	if (code === "EEXIST") throw new RequestError("conflict", error instanceof Error ? error.message : String(error));
	throw new RequestError("bad_request", error instanceof Error ? error.message : String(error));
}

function managedPath(path: string, target = false): string {
	const result = validateFsPath(path);
	if (path.split(/[\\/]+/).includes(".git") || result.split(/[\\/]+/).includes(".git"))
		throw new RequestError("bad_request", "Cannot manage .git paths");
	if (
		target &&
		(!isValidFileName(basename(result), process.platform === "win32") || /(?:^|[\\/])\.{1,2}[\\/]*$/.test(path))
	)
		throw new RequestError("bad_request", "Invalid file name");
	return result;
}

export async function createFile(target: string): Promise<{ path: string }> {
	const path = managedPath(target, true);
	try {
		await mkdir(dirname(path), { recursive: true });
		const handle = await open(path, "wx");
		await handle.close();
		return { path };
	} catch (error) {
		mapFsError(error);
	}
}
export async function createDir(target: string): Promise<{ path: string }> {
	const path = managedPath(target, true);
	try {
		await mkdir(dirname(path), { recursive: true });
		await mkdir(path);
		return { path };
	} catch (error) {
		mapFsError(error);
	}
}

async function checkDescendant(from: string, to: string, directory: boolean): Promise<void> {
	if (!directory) return;
	const source = await realpath(from);
	const parent = await realpath(dirname(to));
	const relativePath = relative(source, parent);
	if (!relativePath || (!relativePath.startsWith(`..${sep}`) && relativePath !== ".." && !isAbsolute(relativePath)))
		throw new RequestError("bad_request", "Cannot place a directory inside itself");
}

async function snapshot(path: string): Promise<string> {
	const info = await lstat(path, { bigint: true });
	const version = [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].map(String);
	const children: string[] = [];
	if (info.isDirectory())
		for (const name of (await readdir(path)).sort())
			children.push(JSON.stringify([name, await snapshot(join(path, name))]));
	return JSON.stringify([version, children]);
}

async function claim(path: string, directory: boolean): Promise<void> {
	if (directory) await mkdir(path);
	else {
		const handle = await open(path, "wx");
		await handle.close();
	}
}

async function transfer(
	from: string,
	to: string,
	suffix: string | undefined,
	moving: boolean,
): Promise<{ path: string }> {
	const source = managedPath(from);
	const target = managedPath(to, true);
	try {
		if (moving) await refuseProtectedPath(source);
		const info = await lstat(source);
		if (moving && source === target) return { path: target };
		await checkDescendant(source, target, info.isDirectory());
		const extension = info.isDirectory() ? "" : extname(target);
		const stem = basename(target).slice(0, basename(target).length - extension.length);
		for (let index = 0; index <= 1000; index++) {
			const name = index === 0 ? basename(target) : `${stem}${suffix}${index === 1 ? "" : ` ${index}`}${extension}`;
			if (!isValidFileName(name, process.platform === "win32"))
				throw new RequestError("bad_request", "Invalid file name");
			const path = index === 0 ? target : join(dirname(target), name);
			if (moving && index === 0) {
				const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
					if (error.code === "ENOENT") return undefined;
					throw error;
				});
				if (
					existing &&
					existing.dev === info.dev &&
					existing.ino === info.ino &&
					dirname(source) === dirname(path) &&
					basename(source).toLowerCase() === basename(path).toLowerCase() &&
					basename(source) !== basename(path)
				) {
					await rename(source, path);
					return { path };
				}
			}
			let claimed = false;
			try {
				if (info.isDirectory() && process.platform === "win32") {
					try {
						await lstat(path);
						const error = new Error("Target exists") as NodeJS.ErrnoException;
						error.code = "EEXIST";
						throw error;
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					}
				} else {
					await claim(path, info.isDirectory());
					claimed = true;
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST" && suffix !== undefined && index < 1000) continue;
				throw error;
			}
			let completed = false;
			try {
				if (moving) {
					try {
						await rename(source, path);
						completed = true;
						return { path };
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
					}
				}
				const before = moving ? await snapshot(source) : undefined;
				if (info.isDirectory()) {
					const staging = await mkdtemp(join(dirname(path), ".argonium-copy-"));
					try {
						await cp(source, staging, { recursive: true, verbatimSymlinks: true });
						await rename(staging, path);
					} finally {
						await rm(staging, { recursive: true, force: true });
					}
				} else {
					// Copy to a private sibling, then replace the claimed placeholder.
					const staging = await mkdtemp(join(dirname(path), ".argonium-copy-"));
					try {
						const temp = join(staging, "entry");
						await cp(source, temp, { recursive: true, verbatimSymlinks: true });
						await rename(temp, path);
					} finally {
						await rm(staging, { recursive: true, force: true });
					}
				}
				completed = true;
				if (moving) {
					try {
						if (before !== (await snapshot(source))) throw new Error("Source changed");
						await rm(source, { recursive: true });
					} catch {
						throw new RequestError("internal", `Copied to ${path}, but could not remove the original`);
					}
				}
				return { path };
			} finally {
				if (claimed && !completed) await rm(path, { recursive: true, force: true });
			}
		}
		throw new RequestError("conflict", "No available target name");
	} catch (error) {
		mapFsError(error);
	}
}
export function renameEntry(from: string, to: string, uniqueSuffix?: string): Promise<{ path: string }> {
	return transfer(from, to, uniqueSuffix, true);
}
export function copyEntry(from: string, to: string, uniqueSuffix?: string): Promise<{ path: string }> {
	return transfer(from, to, uniqueSuffix, false);
}
export async function deleteEntry(target: string): Promise<{ ok: true }> {
	const path = managedPath(target);
	try {
		await refuseProtectedPath(path);
		await lstat(path);
		await rm(path, { recursive: true });
		return { ok: true };
	} catch (error) {
		mapFsError(error);
	}
}

export async function downloadFile(target: string): Promise<{ name: string; data: string; mimeType: string }> {
	const resolved = validateFsPath(target);
	try {
		const info = await stat(resolved);
		if (!info.isFile()) {
			throw new RequestError("bad_request", "Cannot download a directory");
		}
		if (info.size > MAX_DOWNLOAD_BYTES) {
			throw new RequestError("bad_request", "File is too large to download (max 20 MiB)");
		}
		const buf = await readFile(resolved);
		return {
			name: basename(resolved),
			data: buf.toString("base64"),
			mimeType: "application/octet-stream",
		};
	} catch (error) {
		mapFsError(error);
	}
}

const UPLOAD_DAYS = 30;

/**
 * Remove uploads older than UPLOAD_DAYS. They sit in one directory per day, so the directory's name says how old
 * its files are; anything else under `uploads/` (the partial-upload directory) is left alone.
 */
export async function pruneUploads(home: string, now = Date.now()): Promise<string[]> {
	const root = join(home, "uploads");
	const removed: string[] = [];
	for (const name of await readdir(root).catch(() => [] as string[])) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
		const day = Date.parse(`${name}T00:00:00Z`);
		if (Number.isNaN(day) || now - day < UPLOAD_DAYS * 24 * 60 * 60 * 1000) continue;
		await rm(join(root, name), { recursive: true, force: true });
		removed.push(name);
	}
	return removed;
}

/** Where browsing for a folder can start on this machine: the home folder, and every disk or mounted volume. */
export async function listPlaces(): Promise<{
	home: string;
	separator: string;
	roots: { name: string; path: string }[];
}> {
	const roots: { name: string; path: string }[] = [];
	if (process.platform === "win32") {
		for (let code = 65; code <= 90; code++) {
			const drive = `${String.fromCharCode(code)}:\\`;
			if (existsSync(drive)) roots.push({ name: drive.slice(0, 2), path: drive });
		}
	} else {
		roots.push({ name: "/", path: "/" });
		// Other disks and network shares show up under these on macOS and Linux.
		const mounts =
			process.platform === "darwin" ? ["/Volumes"] : ["/mnt", "/media", join("/media", basename(homedir()))];
		for (const mount of mounts) {
			const names = await readdir(mount, { withFileTypes: true }).catch(() => []);
			for (const entry of names) {
				if (entry.name.startsWith(".")) continue;
				const path = join(mount, entry.name);
				const real = await realpath(path).catch(() => undefined);
				// macOS lists the startup disk in /Volumes as a link to "/".
				if (!real || real === "/" || roots.some((root) => root.path === real)) continue;
				const info = await stat(path).catch(() => undefined);
				if (info?.isDirectory()) roots.push({ name: entry.name, path });
			}
		}
	}
	return { home: homedir(), separator: sep, roots };
}
