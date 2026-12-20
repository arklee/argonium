/**
 * File links in chat (decisions D22). Paths are opaque backend strings: this only classifies link
 * text and picks a highlighting language; resolving and reading happen on the backend (fs.readFile).
 */

export type MarkdownLink = { kind: "external" } | { kind: "file"; target: string } | { kind: "ignore" };

/**
 * What a clicked Markdown href points at. Anything without a URL scheme (or a file:// URL) is a file
 * path the backend resolves against the session cwd; other schemes are left alone or ignored.
 * After percho's classifyMarkdownLink (MIT).
 */
export function classifyMarkdownLink(href: string): MarkdownLink {
	const target = href.trim();
	if (!target || target.startsWith("#")) return { kind: "ignore" };
	if (/^(https?|mailto):/i.test(target)) return { kind: "external" };
	if (/^file:\/\//i.test(target)) return { kind: "file", target };
	// Protocol-relative URLs and other schemes (javascript:, data:, vscode:, …) are never opened.
	// A Windows drive (C:\ or C:/) is a path, not a scheme.
	if (target.startsWith("//") || (/^[a-z][a-z\d+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)))
		return isLineAnchored(target) ? { kind: "file", target } : { kind: "ignore" };
	return { kind: "file", target };
}

/** `a.ts:12` parses as scheme "a.ts"; a bare file name with a line number is still a file. */
function isLineAnchored(target: string): boolean {
	return /^[^/:\\]+\.[\w-]+:\d+(?::\d+)?$/.test(target);
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
	cjs: "javascript",
	mjs: "javascript",
	cts: "typescript",
	mts: "typescript",
	h: "c",
	hh: "cpp",
	hpp: "cpp",
	cc: "cpp",
	zsh: "shellscript",
	bash: "shellscript",
	sh: "shellscript",
	jsonl: "json",
	lock: "json",
	mdx: "mdx",
	yml: "yaml",
	txt: "",
	log: "",
};

const LANGUAGE_BY_NAME: Record<string, string> = {
	dockerfile: "docker",
	makefile: "make",
	justfile: "just",
	".bashrc": "shellscript",
	".zshrc": "shellscript",
	".gitignore": "",
	".env": "dotenv",
};

/** Highlighting language for a file name, if `supports` knows it. */
export function languageFor(path: string, supports: (language: string) => boolean): string | undefined {
	const name = (path.split(/[/\\]/).pop() ?? "").toLowerCase();
	const byName = Object.hasOwn(LANGUAGE_BY_NAME, name) ? LANGUAGE_BY_NAME[name] : undefined;
	if (byName !== undefined) return byName && supports(byName) ? byName : undefined;
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return undefined;
	const extension = name.slice(dot + 1);
	const language = Object.hasOwn(LANGUAGE_BY_EXTENSION, extension) ? LANGUAGE_BY_EXTENSION[extension] : extension;
	return language && supports(language) ? language : undefined;
}

export function isMarkdownPath(path: string): boolean {
	return /\.(md|mdx|markdown)$/i.test(path);
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/**
 * Markdown file links survive Streamdown's sanitize/harden steps (which drop `a.ts:42`, `file://` and
 * bare relative paths) by travelling as a sentinel https URL; `fileLinkTarget` unwraps them on click.
 */
const FILE_LINK_PREFIX = "https://argon-file.invalid/?target=";

export function wrapFileHref(href: string): string | undefined {
	const link = classifyMarkdownLink(href);
	return link.kind === "file" ? FILE_LINK_PREFIX + encodeURIComponent(link.target) : undefined;
}

export function isWrappedFileLink(href: string) {
	return href.startsWith(FILE_LINK_PREFIX);
}

export function fileLinkTarget(href: string): string | undefined {
	if (!href.startsWith(FILE_LINK_PREFIX)) return;
	try {
		const target = decodeURIComponent(href.slice(FILE_LINK_PREFIX.length));
		// A sender can type the sentinel URL directly. Validate the encoded path
		// too, since the gateway decodes it while resolving a display target.
		const decoded = decodeURIComponent(target).trim();
		if (/\p{Cc}/u.test(target) || /\p{Cc}/u.test(decoded) || /^[\\/]{2}/.test(decoded)) return;
		if (/^file:\/\//i.test(decoded) && !/^file:\/\/(?:localhost)?\/(?![\\/])/i.test(decoded)) return;
		if (classifyMarkdownLink(decoded).kind !== "file") return;
		const link = classifyMarkdownLink(target);
		return link.kind === "file" ? link.target : undefined;
	} catch {
		return;
	}
}

/** Strips `file://`, `#...` anchors, and trailing `:line[:col]` so `FileIcon` can resolve the extension. */
export function fileLinkIconName(target: string, markdown = true): string {
	let path = target.trim();
	const isFileUrl = /^file:\/\//i.test(path);
	if (isFileUrl) path = path.slice("file://".length);
	const hash = path.indexOf("#");
	if (hash !== -1) path = path.slice(0, hash);
	path = path.replace(/:\d+(?::\d+)?$/, "");
	// Decode after stripping anchors so an encoded # remains part of the file name.
	if (markdown || isFileUrl) {
		try {
			path = decodeURIComponent(path);
		} catch {
			// Malformed escapes: keep the raw path.
		}
	}
	// file:///C:/x → C:/x
	if (isFileUrl && /^\/[a-zA-Z]:[\\/]/.test(path)) path = path.slice(1);
	return path;
}

/** Collapses `.` and `..` segments, keeping the root (`/`, `C:\`) and the original separator. */
function normalizeSegments(path: string, sep: string): string {
	const root = /^(?:[a-zA-Z]:[\\/]|[\\/])/.exec(path)?.[0] ?? "";
	const out: string[] = [];
	for (const part of path.slice(root.length).split(/[\\/]+/)) {
		if (!part || part === ".") continue;
		if (part === ".." && out.length && out[out.length - 1] !== "..") out.pop();
		else if (part !== ".." || !root) out.push(part);
	}
	return root + out.join(sep);
}

export interface ResolvedFileLinkPaths {
	cleanPath: string;
	absolutePath: string;
	relativePath: string;
	fileName: string;
}

/** Resolves clean, absolute, relative paths and file name from a Markdown file link target and optional session `cwd`. */
export function resolveFileLinkPaths(target: string, cwd?: string, markdown = false): ResolvedFileLinkPaths {
	return resolveFilePaths(fileLinkIconName(target, markdown), cwd);
}

/** A tool's file path is literal. Keep # and :number in filenames. */
export function resolveFilePaths(cleanPath: string, cwd?: string): ResolvedFileLinkPaths {
	// `~/…` belongs to the backend machine's home; the client can't expand it, so it stays as written.
	const isHome = cleanPath === "~" || /^~[\\/]/.test(cleanPath);
	const isAbsolute = isHome || cleanPath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(cleanPath);
	const cwdSep = cwd?.includes("\\") && !cwd.includes("/") ? "\\" : "/";
	const normalizedCwd = cwd ? normalizeSegments(cwd, cwdSep) : undefined;

	let absolutePath = isHome ? cleanPath : normalizeSegments(cleanPath, cwdSep);
	if (!isAbsolute && normalizedCwd) {
		absolutePath = normalizeSegments(`${normalizedCwd}${cwdSep}${cleanPath}`, cwdSep);
	}

	let relativePath = isAbsolute ? absolutePath : normalizeSegments(cleanPath, cwdSep);
	if (normalizedCwd && !isHome) {
		const base = normalizedCwd.replace(/[\\/]+$/, "");
		if (absolutePath.startsWith(`${base}/`) || absolutePath.startsWith(`${base}\\`)) {
			relativePath = absolutePath.slice(base.length + 1);
		}
	}

	const lastSegment = cleanPath.split(/[/\\]/).pop();
	const fileName = lastSegment || cleanPath;

	return { cleanPath, absolutePath, relativePath, fileName };
}

/** Only an absolute path may be opened literally. Let the gateway expand home-relative paths. */
export function toolFileTarget(path: string, cwd?: string) {
	const { absolutePath } = resolveFilePaths(path, cwd);
	return /^(?:[a-z]:[\\/]|\/)/i.test(absolutePath) ? { target: absolutePath, literal: true } : { target: path };
}

interface HastNode {
	type: string;
	tagName?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
}

/** Preserve file links through sanitization. Only native replies opt into image reads. */
export function rehypeFileLinks({ images = false } = {}) {
	const walk = (node: HastNode) => {
		if (node.type === "element" && node.tagName === "a" && typeof node.properties?.href === "string") {
			const wrapped = wrapFileHref(node.properties.href);
			if (wrapped) node.properties.href = wrapped;
			// The image preview is a button, so don't nest it inside another interactive control.
			return;
		}
		if (images && node.tagName === "img" && typeof node.properties?.src === "string") {
			const wrapped = wrapFileHref(node.properties.src);
			if (wrapped) node.properties.src = wrapped;
		}
		for (const child of node.children ?? []) walk(child);
	};
	return (tree: HastNode) => walk(tree);
}
