import { realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, sep } from "node:path";

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".webmanifest": "application/manifest+json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".wasm": "application/wasm",
};

const suffix = { br: ".br", gzip: ".gz", identity: "" };
type Encoding = keyof typeof suffix;

// Prefer Brotli on ties. Implicit identity is a fallback unless explicitly excluded.
function preferences(header = "") {
	const weights = new Map<string, number>();
	for (const item of header.toLowerCase().split(",")) {
		const [coding, ...params] = item.trim().split(/\s*;\s*/);
		if (!coding) continue;
		const q = params.length ? /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params.join(";")) : null;
		weights.set(coding, params.length ? Number(q?.[1] ?? 0) : 1);
	}
	const wildcard = weights.get("*");
	const weight = (coding: Encoding) =>
		weights.get(coding) ?? (coding === "identity" ? (wildcard === 0 ? 0 : -1) : (wildcard ?? 0));
	return (["br", "gzip", "identity"] as const).filter((c) => weight(c) !== 0).sort((a, b) => weight(b) - weight(a));
}

function inside(root: string, path: string) {
	const rel = relative(root, path);
	return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function regularFile(root: string, path: string) {
	if (!inside(root, path) || !statSync(path, { throwIfNoEntry: false })?.isFile()) return;
	const real = realpathSync(path);
	if (inside(root, real)) return real;
}

/** Only static Web assets use content negotiation. API responses and WebSockets stay separate. */
export async function serveWeb(root: string, path: string, request: IncomingMessage, response: ServerResponse) {
	try {
		const base = realpathSync(root);
		const file = regularFile(base, join(base, path)) ?? regularFile(base, join(base, "index.html"));
		if (!file) return response.writeHead(404).end();
		const asset = relative(base, file).startsWith(`assets${sep}`);
		response.setHeader("Vary", "Accept-Encoding");
		for (const encoding of preferences(request.headers["accept-encoding"])) {
			const variant = encoding === "identity" ? file : asset && regularFile(base, file + suffix[encoding]);
			if (!variant) continue;
			const body = request.method === "HEAD" ? undefined : await readFile(variant);
			response.writeHead(200, {
				"Content-Type": MIME[extname(file)] ?? "application/octet-stream",
				"Content-Length": body?.length ?? statSync(variant).size,
				"Cache-Control": asset ? "public, max-age=31536000, immutable" : "no-store",
				...(encoding === "identity" ? {} : { "Content-Encoding": encoding }),
			});
			return response.end(body);
		}
		response.writeHead(406).end();
	} catch {
		response.writeHead(404).end();
	}
}
