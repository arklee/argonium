import { toBase64 } from "./base64";

const MIME_EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
	"image/svg+xml": "svg",
	"image/bmp": "bmp",
	"image/avif": "avif",
};

const KNOWN_IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const BASE64_DATA_URL_RE = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/;

export function parseDataUrl(src: string): { mimeType: string; bytes: Uint8Array<ArrayBuffer> } | null {
	const match = BASE64_DATA_URL_RE.exec(src.trim());
	if (!match) return null;
	const mimeType = match[1]?.trim().toLowerCase();
	const base64 = match[2]?.replace(/\s+/g, "");
	if (!mimeType || !base64) return null;
	const binary = atob(base64);
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return { mimeType, bytes };
}

export function extensionForMime(mimeType: string): string {
	const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
	return MIME_EXTENSIONS[normalized] ?? "png";
}

function formatTimestamp(now: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export function resolveImageFilename(
	src: string,
	filename?: string,
	mimeType?: string,
	now: Date = new Date(),
): string {
	const trimmed = filename?.trim();
	if (trimmed) {
		const base = trimmed.split(/[/\\]/).pop()?.trim();
		if (base) {
			const hasExtension = base.indexOf(".", 1) > 0;
			if (!hasExtension && mimeType) {
				return `${base}.${extensionForMime(mimeType)}`;
			}
			return base;
		}
	}

	if (src.startsWith("http://") || src.startsWith("https://")) {
		try {
			const url = new URL(src);
			const rawBase = url.pathname.split("/").pop();
			if (rawBase) {
				const decoded = decodeURIComponent(rawBase);
				if (KNOWN_IMAGE_EXTENSIONS.test(decoded)) {
					return decoded;
				}
			}
		} catch {
			// Fall through to timestamped filename.
		}
	}

	const ext = extensionForMime(mimeType ?? "image/png");
	return `image-${formatTimestamp(now)}.${ext}`;
}

export async function imageSrcToBlob(src: string): Promise<Blob> {
	const parsed = parseDataUrl(src);
	if (parsed) {
		return new Blob([parsed.bytes], { type: parsed.mimeType });
	}
	const res = await fetch(src);
	if (!res.ok) {
		throw new Error(`HTTP ${res.status}`);
	}
	return res.blob();
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob((blob) => {
			if (blob) resolve(blob);
			else reject(new Error("Canvas toBlob returned null"));
		}, "image/png");
	});
}

async function decodeViaImageElement(
	blob: Blob,
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D) => void }> {
	const url = URL.createObjectURL(blob);
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error("Failed to load image"));
			el.src = url;
		});
		const width = img.naturalWidth || img.width;
		const height = img.naturalHeight || img.height;
		return {
			width,
			height,
			draw: (ctx) => ctx.drawImage(img, 0, 0, width, height),
		};
	} finally {
		URL.revokeObjectURL(url);
	}
}

export async function blobToPngBlob(blob: Blob): Promise<Blob> {
	if (blob.type === "image/png") {
		return blob;
	}

	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
	if (!ctx) {
		throw new Error("Could not acquire 2D canvas context");
	}

	// createImageBitmap rejects some formats the <img> decoder handles (Chromium: SVG), so fall back on failure too.
	const bitmap =
		typeof createImageBitmap === "function" ? await createImageBitmap(blob).catch(() => undefined) : undefined;
	if (bitmap) {
		try {
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			ctx.drawImage(bitmap, 0, 0);
			return await canvasToPngBlob(canvas);
		} finally {
			bitmap.close();
		}
	}

	const decoded = await decodeViaImageElement(blob);
	canvas.width = decoded.width;
	canvas.height = decoded.height;
	decoded.draw(ctx);
	return canvasToPngBlob(canvas);
}

export async function copyImageToClipboard(src: string): Promise<void> {
	if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
		throw new Error("Image clipboard write is not supported");
	}
	const item = new ClipboardItem({
		"image/png": imageSrcToBlob(src).then(blobToPngBlob),
	});
	await navigator.clipboard.write([item]);
}

function triggerAnchorDownload(href: string, download: string): void {
	const anchor = document.createElement("a");
	anchor.href = href;
	anchor.download = download;
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
}

export async function saveImage(src: string, filename?: string): Promise<void> {
	let blob: Blob;
	try {
		blob = await imageSrcToBlob(src);
	} catch (error) {
		if (src.startsWith("http://") || src.startsWith("https://")) {
			// The fetch failed (usually CORS). Browsers ignore `download` on cross-origin links and would
			// navigate the app away, so open the image in a new window instead (desktop hands it to the OS).
			window.open(src, "_blank", "noopener,noreferrer");
			return;
		}
		throw error;
	}
	const name = resolveImageFilename(src, filename, blob.type);
	const save = globalThis.window?.argonDesktop?.saveFile;
	if (save) {
		await save(name, toBase64(new Uint8Array(await blob.arrayBuffer())));
		return;
	}
	const url = URL.createObjectURL(blob);
	triggerAnchorDownload(url, name);
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
