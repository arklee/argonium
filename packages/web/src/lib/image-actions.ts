import { decodeBase64, saveDownload } from "./download";
import { openWebLink } from "./external-links";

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

function base64Image(src: string) {
	const match = BASE64_DATA_URL_RE.exec(src.trim());
	if (!match) return null;
	const mimeType = match[1]?.trim().toLowerCase();
	const base64 = match[2]?.replace(/\s+/g, "");
	if (!mimeType || !base64) return null;
	return { mimeType, data: base64.padEnd(Math.ceil(base64.length / 4) * 4, "=") };
}

export function parseDataUrl(src: string) {
	const image = base64Image(src);
	return image && { mimeType: image.mimeType, bytes: decodeBase64(image.data) };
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

export async function saveImage(src: string, filename?: string): Promise<void> {
	const image = base64Image(src);
	if (image) {
		await saveDownload({ name: resolveImageFilename(src, filename, image.mimeType), ...image });
		return;
	}
	let blob: Blob;
	try {
		blob = await imageSrcToBlob(src);
	} catch (error) {
		// Cross-origin images can render even when the server forbids reading their bytes.
		if (/^https?:\/\//i.test(src)) return openWebLink(src);
		throw error;
	}
	await saveDownload({ name: resolveImageFilename(src, filename, blob.type), data: blob });
}
