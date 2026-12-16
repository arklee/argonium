import { SkinError, type SkinFile } from "./types";
import { MiB } from "./zip";

function svgRoot(bytes: Uint8Array) {
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimStart();
	} catch {
		return;
	}
	while (text.startsWith("<!--") || text.startsWith("<?xml") || text.startsWith("<!DOCTYPE")) {
		const delimiter = text.startsWith("<!--") ? "-->" : text.startsWith("<?xml") ? "?>" : ">";
		const end = text.indexOf(delimiter);
		if (end < 0) return;
		text = text.slice(end + delimiter.length).trimStart();
	}
	if (/^<svg[\s/>]/.test(text)) return text.split(">", 1)[0];
}

export function image(name: string, bytes: Uint8Array): SkinFile {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	const matches = (offset: number, s: string) => Array.from(s).every((c, i) => bytes[offset + i] === c.charCodeAt(0));
	const u16 = (i: number) => view.getUint16(i, true);
	let type: SkinFile["type"];
	let width: number | undefined, height: number | undefined;
	if (bytes.length >= 24 && matches(0, "\x89PNG\r\n\x1a\n")) {
		type = "image/png";
		width = view.getUint32(16);
		height = view.getUint32(20);
	} else if (bytes.length >= 10 && (matches(0, "GIF89a") || matches(0, "GIF87a"))) {
		type = "image/gif";
		width = u16(6);
		height = u16(8);
	} else if (matches(0, "RIFF") && matches(8, "WEBP")) {
		type = "image/webp";
		if (matches(12, "VP8X") && bytes.length >= 30) {
			width = 1 + (view.getUint32(24, true) & 0xffffff);
			height = 1 + (view.getUint32(26, true) >>> 8);
		} else if (matches(12, "VP8L") && bytes.length >= 25) {
			const bits = view.getUint32(21, true);
			width = 1 + (bits & 0x3fff);
			height = 1 + ((bits >>> 14) & 0x3fff);
		} else if (matches(12, "VP8 ") && bytes.length >= 30) {
			width = u16(26) & 0x3fff;
			height = u16(28) & 0x3fff;
		}
	} else {
		const root = svgRoot(bytes);
		if (!root) throw new SkinError("unsupported_file", name);
		if (bytes.length > MiB) throw new SkinError("too_large");
		type = "image/svg+xml";
		const dimension = (key: string) => {
			const match = root.match(new RegExp(`\\s${key}\\s*=\\s*["']([0-9.]+)(?:px)?["']`));
			return match ? Number(match[1]) : undefined;
		};
		width = dimension("width");
		height = dimension("height");
	}
	for (const side of [width, height]) {
		if (side === undefined) continue;
		if (side > 4096) throw new SkinError("image_too_large", name);
		if (!(side > 0)) throw new SkinError("unsupported_file", name);
	}
	return { bytes, type, width, height };
}
