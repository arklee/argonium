import { afterEach, describe, expect, it, vi } from "vitest";
import { copyImageToClipboard, extensionForMime, parseDataUrl, resolveImageFilename, saveImage } from "./image-actions";

const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";
const JPEG_DATA_URL = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("parseDataUrl", () => {
	it("parses valid PNG and JPEG base64 data URLs", () => {
		const png = parseDataUrl(PNG_DATA_URL);
		expect(png?.mimeType).toBe("image/png");
		expect(Array.from(png?.bytes ?? [])).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

		const jpeg = parseDataUrl(JPEG_DATA_URL);
		expect(jpeg?.mimeType).toBe("image/jpeg");
		expect(jpeg?.bytes.length).toBeGreaterThan(0);
	});

	it("returns null for non-data or non-base64 URLs", () => {
		expect(parseDataUrl("https://example.com/a.png")).toBeNull();
		expect(parseDataUrl("data:image/svg+xml,<svg></svg>")).toBeNull();
		expect(parseDataUrl("")).toBeNull();
	});
});

describe("extensionForMime", () => {
	it("maps common image MIME types and falls back to png", () => {
		expect(extensionForMime("image/png")).toBe("png");
		expect(extensionForMime("image/jpeg")).toBe("jpg");
		expect(extensionForMime("image/webp")).toBe("webp");
		expect(extensionForMime("image/gif")).toBe("gif");
		expect(extensionForMime("image/svg+xml")).toBe("svg");
		expect(extensionForMime("image/unknown")).toBe("png");
	});
});

describe("resolveImageFilename", () => {
	it("uses explicit filename, strips directory segments, and adds extension when missing", () => {
		expect(resolveImageFilename(PNG_DATA_URL, "assets/photo.webp", "image/webp")).toBe("photo.webp");
		expect(resolveImageFilename(JPEG_DATA_URL, "dir\\screenshot", "image/jpeg")).toBe("screenshot.jpg");
	});

	it("extracts basename from HTTP(S) URLs with image extension", () => {
		expect(resolveImageFilename("https://example.com/path/chart%201.png?w=800")).toBe("chart 1.png");
	});

	it("falls back to timestamped filename", () => {
		const now = new Date(2026, 11, 9, 8, 5, 3);
		expect(resolveImageFilename(JPEG_DATA_URL, undefined, "image/jpeg", now)).toBe("image-20261209-080503.jpg");
	});
});

describe("copyImageToClipboard", () => {
	it("writes PNG data directly without using canvas", async () => {
		const write = vi.fn().mockResolvedValue(undefined);
		class MockClipboardItem {
			constructor(public readonly items: Record<string, Blob | Promise<Blob>>) {}
		}
		vi.stubGlobal("navigator", { clipboard: { write } });
		vi.stubGlobal("ClipboardItem", MockClipboardItem);
		const createElement = vi.fn();
		vi.stubGlobal("document", { createElement });

		await copyImageToClipboard(PNG_DATA_URL);

		expect(write).toHaveBeenCalledTimes(1);
		const item = write.mock.calls[0]?.[0]?.[0] as MockClipboardItem;
		const blob = await item.items["image/png"];
		expect(blob?.type).toBe("image/png");
		expect(createElement).not.toHaveBeenCalled();
	});

	it("converts non-PNG images to PNG via canvas", async () => {
		const write = vi.fn().mockResolvedValue(undefined);
		class MockClipboardItem {
			constructor(public readonly items: Record<string, Blob | Promise<Blob>>) {}
		}
		const pngBlob = new Blob(["png"], { type: "image/png" });
		const drawImage = vi.fn();
		const fakeCanvas = {
			width: 0,
			height: 0,
			getContext: vi.fn(() => ({ drawImage })),
			toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(pngBlob)),
		};
		const close = vi.fn();
		vi.stubGlobal("navigator", { clipboard: { write } });
		vi.stubGlobal("ClipboardItem", MockClipboardItem);
		vi.stubGlobal("document", { createElement: vi.fn(() => fakeCanvas) });
		vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 100, height: 80, close }));

		await copyImageToClipboard(JPEG_DATA_URL);

		const item = write.mock.calls[0]?.[0]?.[0] as MockClipboardItem;
		const resolved = await item.items["image/png"];
		expect(resolved).toBe(pngBlob);
		expect(fakeCanvas.width).toBe(100);
		expect(fakeCanvas.height).toBe(80);
		expect(drawImage).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("falls back to <img> decoding when createImageBitmap rejects (e.g. SVG)", async () => {
		class MockClipboardItem {
			constructor(public readonly items: Record<string, Blob | Promise<Blob>>) {}
		}
		const write = vi.fn().mockResolvedValue(undefined);
		const pngBlob = new Blob([new Uint8Array([1])], { type: "image/png" });
		const drawImage = vi.fn();
		const fakeCanvas = {
			width: 0,
			height: 0,
			getContext: vi.fn(() => ({ drawImage })),
			toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(pngBlob)),
		};
		class FakeImage {
			naturalWidth = 40;
			naturalHeight = 30;
			width = 0;
			height = 0;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			set src(_value: string) {
				queueMicrotask(() => this.onload?.());
			}
		}
		vi.stubGlobal("navigator", { clipboard: { write } });
		vi.stubGlobal("ClipboardItem", MockClipboardItem);
		vi.stubGlobal("document", { createElement: vi.fn(() => fakeCanvas) });
		vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("unsupported")));
		vi.stubGlobal("Image", FakeImage);
		vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:svg"), revokeObjectURL: vi.fn() }));

		await copyImageToClipboard("data:image/svg+xml;base64,PHN2Zy8+");

		const item = write.mock.calls[0]?.[0]?.[0] as MockClipboardItem;
		expect(await item.items["image/png"]).toBe(pngBlob);
		expect(fakeCanvas.width).toBe(40);
		expect(fakeCanvas.height).toBe(30);
		expect(drawImage).toHaveBeenCalledTimes(1);
	});

	it("throws when clipboard.write is unavailable", async () => {
		vi.stubGlobal("navigator", {});
		await expect(copyImageToClipboard(PNG_DATA_URL)).rejects.toThrow("not supported");
	});
});

describe("saveImage", () => {
	it("respects a cancelled native save without starting a browser download", async () => {
		const saveFile = vi.fn().mockResolvedValue(false);
		vi.stubGlobal("window", { argonDesktop: { saveFile } });
		await saveImage(JPEG_DATA_URL, "photo.jpg");
		expect(saveFile).toHaveBeenCalledWith("photo.jpg", "/9j/4AAQSkZJRg==");
	});

	it("surfaces native write failures without opening the remote URL", async () => {
		const open = vi.fn();
		const saveFile = vi.fn().mockRejectedValue(new Error("Disk full"));
		vi.stubGlobal("window", { argonDesktop: { saveFile }, open });
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("image")));
		await expect(saveImage("https://example.com/a.png")).rejects.toThrow("Disk full");
		expect(open).not.toHaveBeenCalled();
	});

	it("creates an object URL with original MIME type and triggers download", async () => {
		vi.useFakeTimers();
		const click = vi.fn();
		const remove = vi.fn();
		const anchor = { href: "", download: "", rel: "", click, remove };
		const appendChild = vi.fn();
		vi.stubGlobal("document", {
			createElement: vi.fn(() => anchor),
			body: { appendChild },
		});
		const createObjectURL = vi.fn((_blob: Blob) => "blob:mock-url");
		const revokeObjectURL = vi.fn();
		vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

		await saveImage(JPEG_DATA_URL, "photo.jpg");

		expect(createObjectURL).toHaveBeenCalledTimes(1);
		const passedBlob = createObjectURL.mock.calls[0]?.[0];
		expect(passedBlob?.type).toBe("image/jpeg");
		expect(anchor.href).toBe("blob:mock-url");
		expect(anchor.download).toBe("photo.jpg");
		expect(appendChild).toHaveBeenCalledWith(anchor);
		expect(click).toHaveBeenCalledTimes(1);
		expect(remove).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(60_000);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
	});

	it("opens a cross-origin image in a new window when fetching fails instead of navigating the app", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		const open = vi.fn();
		vi.stubGlobal("window", { open });
		const createElement = vi.fn();
		vi.stubGlobal("document", { createElement, body: { appendChild: vi.fn() } });

		await saveImage("https://example.com/a/cat.png");

		expect(open).toHaveBeenCalledWith("https://example.com/a/cat.png", "_blank", "noopener,noreferrer");
		expect(createElement).not.toHaveBeenCalled();
	});
});
