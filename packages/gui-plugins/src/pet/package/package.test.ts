import { expect, it } from "vitest";
import { animationFor, PET_STATES, petPackageFromFiles, readPetPackage, writePetPackage } from "./index";
import { type Entry, MiB, zip } from "./zip";

const text = (s: string) => new TextEncoder().encode(s);
function png(w = 96, h = 64) {
	const bytes = new Uint8Array(24);
	bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
	const view = new DataView(bytes.buffer);
	view.setUint32(16, w);
	view.setUint32(20, h);
	return bytes;
}
const gif = text("GIF89a \0@\0");
const json = (data: unknown, name = "pet.json") => ({ name, bytes: text(JSON.stringify(data)) });
const idle = { name: "idle.gif", bytes: gif };
const atlas = { name: "art.png", bytes: png() };
const load = (...files: Entry[]) => petPackageFromFiles(files, "  ");
const read = (bytes: Uint8Array) => readPetPackage(bytes, "  Luna ");
const rect = { x: 0, y: 0, w: 32, h: 32 };
const frames = [
	{ frame: rect, duration: 1 },
	{ frame: { ...rect, x: 32 }, duration: 16000 },
];

it("strips one directory, skips metadata, detects images by content and drops unused images", async () => {
	const pkg = await read(
		zip([
			{ name: "cat/", bytes: text("") },
			{ name: "cat\\IDLE.bin", bytes: gif },
			{ name: "cat/Working.gif", bytes: png() },
			{ name: "cat/extra", bytes: gif },
			...["__MACOSX/._x", ".DS_Store", "Thumbs.db", "desktop.ini"].map((name) => ({ name, bytes: text("") })),
		]),
	);
	expect(pkg.manifest).toMatchObject({ name: "Luna", size: { width: 32, height: 64 } });
	expect(Object.keys(pkg.files)).toEqual(["IDLE.bin", "Working.gif"]);
	expect(pkg.files["Working.gif"]?.type).toBe("image/png");
	for (const state of PET_STATES)
		expect(animationFor(pkg.manifest, state)).toBe(
			state === "working" ? pkg.manifest.states.working : pkg.manifest.states.idle,
		);
});

it("normalizes all four forms and round trips referenced files and explicit frames", async () => {
	const pkg = await load(
		idle,
		atlas,
		json({
			name: "  猫 ",
			size: { width: 1, height: 800 },
			states: {
				idle: "idle.gif",
				unknown: "absent",
				working: { sheet: "art.png", aseprite: "cat.json" },
				attention: { sheet: "art.png", frames: 5, columns: 3, fps: 10 },
				done: { sheet: "art.png", frames: [{ ...rect, duration: 30 }], direction: "reverse" },
			},
		}),
		json(
			{ frames, meta: { frameTags: [{ name: "WORKING", from: 0, to: 1, direction: "pingpong_reverse" }] } },
			"cat.json",
		),
	);
	expect(pkg.manifest).toMatchObject({
		version: 1,
		name: "猫",
		size: { width: 16, height: 512 },
		states: {
			working: { direction: "pingpong", frames: [{ duration: 16 }, { duration: 10000 }] },
			done: { direction: "reverse" },
		},
	});
	const grid = pkg.manifest.states.attention;
	expect(grid?.kind === "sheet" && grid.frames[4]).toEqual({ ...rect, x: 32, y: 32, duration: 100 });
	expect(await read(writePetPackage(pkg))).toEqual(pkg);
});

it("infers Aseprite hash tags in insertion order, preferring loose images", async () => {
	const pkg = await load(
		atlas,
		idle,
		json({
			frames: { z: frames[1], a: frames[0] },
			meta: {
				image: "src/ART.PNG",
				frameTags: [
					{ name: "Idle", from: 0, to: 1 },
					{ name: "PoKe", from: 0, to: 1, direction: "pingpong" },
				],
			},
		}),
	);
	expect(pkg.manifest.states).toMatchObject({
		idle: { kind: "image" },
		poke: { direction: "pingpong", frames: [{ x: 32 }, { x: 0 }] },
	});
});
it("uses untagged frames on request and defaults to the first frame size", async () => {
	const pkg = await load(atlas, json({ frames, states: { idle: { sheet: "art.png", aseprite: "pet.json" } } }));
	expect(pkg.manifest).toMatchObject({
		name: "Pet",
		size: { width: 32, height: 32 },
		states: { idle: { frames: [{ x: 0 }, { x: 32 }] } },
	});
});
it("recognizes SVG prologs", async () => {
	const pkg = await load({ name: "idle", bytes: text('\uFEFF <?xml version="1.0"?><!--x--><!DOCTYPE svg><svg/>') });
	expect(pkg.manifest.size).toEqual({ width: 128, height: 128 });
	expect(pkg.files.idle?.type).toBe("image/svg+xml");
});
it.each(["VP8L", "VP8X", "VP8 "])("reads %s dimensions", async (kind) => {
	const bytes = new Uint8Array(30);
	bytes.set(text(`RIFF....WEBP${kind}`));
	if (kind === "VP8L") new DataView(bytes.buffer).setUint32(21, 31 + (63 << 14), true);
	else if (kind === "VP8X") bytes.set([31, 0, 0, 63], 24);
	else bytes.set([32, 0, 64], 26);
	expect((await load({ name: "idle", bytes })).manifest.size).toEqual({ width: 32, height: 64 });
});

it("rejects invalid files, limits and references", async () => {
	await expect(load(atlas)).rejects.toMatchObject({ code: "no_idle" });
	await expect(load(...Array(65).fill(idle))).rejects.toMatchObject({ code: "too_many_files" });
	await expect(load({ name: "idle", bytes: png(4097) })).rejects.toMatchObject({ code: "image_too_large" });
	await expect(load({ name: "x.png", bytes: text("<html><svg/>") })).rejects.toMatchObject({
		code: "unsupported_file",
		detail: "x.png",
	});
	await expect(load({ name: "pet.json", bytes: text("{") })).rejects.toMatchObject({ code: "bad_manifest" });
	await expect(load(json({ states: { idle: "lost" } }))).rejects.toMatchObject({
		code: "missing_file",
		detail: "lost",
	});
	await expect(load({ name: "x.json", bytes: new Uint8Array(MiB + 1) })).rejects.toMatchObject({ code: "too_large" });
	await expect(read(new Uint8Array(10 * MiB + 1))).rejects.toMatchObject({ code: "too_large" });
	await expect(read(gif)).rejects.toMatchObject({ code: "not_zip" });
});
it.each([0, "2", [{ ...rect, x: 65, duration: 30 }], [{ ...rect, w: 0, duration: 20 }], 513])(
	"validates frames %j",
	async (value) => {
		await expect(load(atlas, json({ states: { idle: { sheet: "art.png", frames: value } } }))).rejects.toMatchObject({
			code: value === 513 ? "too_many_frames" : "bad_manifest",
		});
	},
);
it.each(["../idle.gif", "/idle.gif", "C:\\idle.gif", "a\0b"])("rejects unsafe paths %j", async (name) => {
	await expect(read(zip([{ name, bytes: gif }]))).rejects.toMatchObject({ code: "corrupt" });
});
it("checks CRC, encryption, ZIP64 and methods", async () => {
	for (const [offset, code] of [
		[16, "corrupt"],
		[8, "unsupported_compression"],
		[10, "unsupported_compression"],
		[24, "corrupt"],
	] as const) {
		const data = zip([idle]);
		const central = data.length - 22 - 46 - idle.name.length;
		data.fill(255, central + offset, central + offset + 4);
		await expect(read(data)).rejects.toMatchObject({ code });
	}
});

// Replace the STORE payload, retaining the CRC of the original uncompressed bytes.
async function deflated(bytes: Uint8Array, declared = bytes.length) {
	const data = zip([{ name: "idle", bytes }]);
	const stream = new Blob([bytes.slice()]).stream().pipeThrough(new CompressionStream("deflate-raw"));
	const packed = new Uint8Array(await new Response(stream).arrayBuffer());
	const central = 34 + packed.length;
	const out = new Uint8Array(central + 50 + 22);
	out.set(data.subarray(0, 34));
	out.set(packed, 34);
	out.set(data.subarray(34 + bytes.length), central);
	const view = new DataView(out.buffer);
	for (const offset of [8, central + 10]) {
		view.setUint16(offset, 8, true);
		view.setUint32(offset + 10, packed.length, true);
		view.setUint32(offset + 14, declared, true);
	}
	view.setUint32(out.length - 6, central, true);
	return out;
}
it("reads raw DEFLATE and cancels when output exceeds declared size", async () => {
	expect((await read(await deflated(gif))).files.idle?.bytes).toEqual(gif);
	await expect(read(await deflated(new Uint8Array(MiB), 1024))).rejects.toMatchObject({ code: "too_large" });
});

it("chooses a named tag and uses default grid timing", async () => {
	const pkg = await load(
		atlas,
		json({
			states: {
				idle: { sheet: "art.png", aseprite: "art.json", tag: "Rest" },
				sleep: { sheet: "art.png", frames: 3 },
			},
		}),
		json({ frames, meta: { frameTags: [{ name: "rest", from: 1, to: 1, direction: "reverse" }] } }, "art.json"),
	);
	expect(pkg.manifest.states).toMatchObject({
		idle: { direction: "reverse", frames: [{ x: 32 }] },
		sleep: { frames: [{ x: 0, duration: 125 }, { x: 32 }, { x: 64 }] },
	});
});

it("enforces the loose file total and STORE export limits", async () => {
	const bytes = new Uint8Array(8 * MiB);
	bytes.set(gif);
	await expect(
		load(...["idle", "sleep", "done", "error", "working"].map((name) => ({ name, bytes }))),
	).rejects.toMatchObject({ code: "too_large" });
	const pkg = await load({ name: "idle", bytes }, { name: "sleep", bytes });
	expect(() => writePetPackage(pkg)).toThrow("too_large");
});
