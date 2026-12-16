/**
 * File attachment model, `@ref` serialization, and leading-ref parsing for user messages.
 *
 * Kept pure and independent of the composer UI so a future inline rich-text editor can swap in
 * inline file-tag nodes without changing the prompt wire format or transcript rendering.
 */

import { basename } from "@/lib/format";

export type FileAttachmentSource = "upload" | "workspace";
export type FileAttachmentStatus = "uploading" | "ready" | "error";

export interface FileAttachment {
	id: string;
	name: string;
	/** Path inserted into the prompt (relative to cwd for workspace files, backend path for uploads). */
	ref: string;
	/** Navigation target (backend path or workspace-relative path). */
	openPath: string;
	isDir: boolean;
	source: FileAttachmentSource;
	size?: number;
	status: FileAttachmentStatus;
	progress?: number;
	error?: string;
}

export type PersistedFileAttachment = Pick<
	FileAttachment,
	"id" | "name" | "ref" | "openPath" | "isDir" | "source" | "size"
>;

export interface ParsedFileRef {
	ref: string;
	name: string;
	isDir: boolean;
	source: FileAttachmentSource;
}

const UPLOAD_PATH_RE = /(?:^|[/\\])uploads[/\\]\d{4}-\d{2}-\d{2}[/\\][0-9a-fA-F]{8}[/\\]/;

/**
 * Normalize a file reference before quoting/emitting:
 * - directories end with `/` (unless already ending with `/` or `\`)
 * - bare extensionless filenames (e.g. `Makefile`) get a `./` prefix so they never collide with `@subagent` mentions
 */
export function normalizeFileRef(path: string, isDir = false): string {
	if (isDir) return /[/\\]$/.test(path) ? path : `${path}/`;
	if (!/[/\\.]/.test(path)) return `./${path}`;
	return path;
}

/** `@path`, quoted like pi's editor when the path has spaces or quotes. */
export function fileReference(path: string, isDir = false): string {
	const normalized = normalizeFileRef(path, isDir);
	return /[\s"']/.test(normalized) ? `@"${normalized}"` : `@${normalized}`;
}

/** Prepend ready file attachments as a leading `@ref` header line separated by a blank line. */
export function serializePromptWithFiles(text: string, files: readonly FileAttachment[]): string {
	const ready = files.filter((file) => file.status === "ready" && file.ref.length > 0);
	const trimmed = text.trim();
	if (ready.length === 0) return trimmed;
	const header = ready.map((file) => fileReference(file.ref, file.isDir)).join(" ");
	return trimmed ? `${header}\n\n${trimmed}` : header;
}

export function isUploadPath(path: string): boolean {
	return UPLOAD_PATH_RE.test(path);
}

function looksLikeFileRef(path: string, quoted: boolean): boolean {
	return quoted || /[/\\]/.test(path) || path.includes(".");
}

interface RawToken {
	path: string;
	quoted: boolean;
}

function tokenizeFileHeader(line: string): RawToken[] | null {
	const trimmed = line.trim();
	if (!trimmed) return null;
	const tokens: RawToken[] = [];
	let i = 0;
	while (i < trimmed.length) {
		while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t")) i++;
		if (i >= trimmed.length) break;
		if (trimmed[i] !== "@") return null;
		i++;
		if (i >= trimmed.length) return null;
		if (trimmed[i] === '"') {
			i++;
			const start = i;
			const close = trimmed.indexOf('"', start);
			if (close === -1) return null;
			const path = trimmed.slice(start, close);
			if (!path) return null;
			i = close + 1;
			if (i < trimmed.length && trimmed[i] !== " " && trimmed[i] !== "\t") return null;
			tokens.push({ path, quoted: true });
		} else {
			const start = i;
			while (i < trimmed.length && trimmed[i] !== " " && trimmed[i] !== "\t") i++;
			const path = trimmed.slice(start, i);
			if (!path) return null;
			tokens.push({ path, quoted: false });
		}
	}
	if (tokens.length === 0) return null;
	if (tokens.some((token) => !looksLikeFileRef(token.path, token.quoted))) return null;
	return tokens;
}

/**
 * Extract leading `@path` file references from a user message when they appear on the first line
 * (either as the entire message or followed by a blank line).
 */
export function extractLeadingFileRefs(text: string): { refs: ParsedFileRef[]; body: string } {
	const nl = text.indexOf("\n");
	if (nl !== -1 && text[nl + 1] !== "\n") {
		return { refs: [], body: text };
	}
	const firstLine = nl === -1 ? text : text.slice(0, nl);
	const tokens = tokenizeFileHeader(firstLine);
	if (!tokens) return { refs: [], body: text };
	const refs: ParsedFileRef[] = tokens.map(({ path }) => ({
		ref: path,
		name: basename(path) || path,
		isDir: /[/\\]$/.test(path),
		source: isUploadPath(path) ? "upload" : "workspace",
	}));
	const body = nl === -1 ? "" : text.slice(nl + 2).replace(/^\n+/, "");
	return { refs, body };
}

export function toPersistedFileAttachment(file: FileAttachment): PersistedFileAttachment {
	return {
		id: file.id,
		name: file.name,
		ref: file.ref,
		openPath: file.openPath,
		isDir: file.isDir,
		source: file.source,
		...(file.size !== undefined ? { size: file.size } : {}),
	};
}

export function isPersistedFileAttachment(value: unknown): value is PersistedFileAttachment {
	const item = value as PersistedFileAttachment | null | undefined;
	return (
		!!item &&
		typeof item.id === "string" &&
		typeof item.name === "string" &&
		typeof item.ref === "string" &&
		typeof item.openPath === "string" &&
		typeof item.isDir === "boolean" &&
		(item.source === "upload" || item.source === "workspace") &&
		(item.size === undefined || typeof item.size === "number")
	);
}

export function hydrateFileAttachment(item: PersistedFileAttachment): FileAttachment {
	return { ...item, status: "ready" };
}
