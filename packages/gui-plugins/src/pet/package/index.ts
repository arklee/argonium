import { image } from "./image";
import {
	PET_STATES,
	type PetPackage,
	type PetState,
	type SkinAnimation,
	SkinError,
	type SkinFile,
	type SkinFrame,
	type SkinManifest,
} from "./types";
import { Budget, type Entry, entryName, path, unzip, zip } from "./zip";

export { indexedDbSkinStore, type SkinStore, type StoredSkin } from "./store";
export * from "./types";

type Obj = Record<string, unknown>;
function valid(ok: unknown): asserts ok {
	if (!ok) throw new SkinError("bad_manifest");
}
function object(v: unknown): Obj {
	valid(v && typeof v === "object" && !Array.isArray(v));
	return v as Obj;
}
function string(v: unknown) {
	valid(typeof v === "string");
	return v;
}
function number(v: unknown) {
	valid(typeof v === "number" && Number.isFinite(v));
	return v;
}
function integer(v: unknown) {
	const n = number(v);
	valid(Number.isInteger(n) && n >= 0);
	return n;
}
function count(v: unknown) {
	const n = integer(v);
	if (n > 512) throw new SkinError("too_many_frames");
	valid(n > 0);
	return n;
}
function direction(v: unknown, aseprite = false): "forward" | "reverse" | "pingpong" {
	if (v === undefined) return "forward";
	if (aseprite && v === "pingpong_reverse") return "pingpong";
	valid(v === "forward" || v === "reverse" || v === "pingpong");
	return v;
}
function frame(rect: Obj, ms: unknown, sheet: SkinFile): SkinFrame {
	const x = integer(rect.x),
		y = integer(rect.y),
		w = integer(rect.w),
		h = integer(rect.h);
	valid(w >= 1 && h >= 1 && x + w <= (sheet.width ?? Infinity) && y + h <= (sheet.height ?? Infinity));
	return { x, y, w, h, duration: Math.min(10000, Math.max(16, number(ms))) };
}
function grid(spec: Obj, sheet: SkinFile) {
	const n = count(spec.frames);
	const columns = spec.columns === undefined ? n : integer(spec.columns);
	const fps = spec.fps === undefined ? 8 : number(spec.fps);
	valid(columns > 0 && fps > 0 && sheet.width && sheet.height);
	const w = sheet.width / columns,
		h = sheet.height / Math.ceil(n / columns);
	return Array.from({ length: n }, (_, i) =>
		frame({ x: (i % columns) * w, y: Math.floor(i / columns) * h, w, h }, Math.round(1000 / fps), sheet),
	);
}

function tags(data: Obj) {
	const meta = data.meta === undefined ? {} : object(data.meta);
	if (meta.frameTags === undefined) return [];
	valid(Array.isArray(meta.frameTags));
	return meta.frameTags.map((t) => {
		const tag = object(t);
		return {
			name: string(tag.name).toLowerCase(),
			from: integer(tag.from),
			to: integer(tag.to),
			direction: direction(tag.direction, true),
		};
	});
}

function aseprite(data: Obj, file: string, sheet: SkinFile, tag?: ReturnType<typeof tags>[number]): SkinAnimation {
	const source = Array.isArray(data.frames) ? data.frames : Object.values(object(data.frames));
	const from = tag?.from ?? 0,
		to = tag?.to ?? source.length - 1;
	valid(from <= to && to < source.length);
	count(to - from + 1);
	const frames = source.slice(from, to + 1).map((item) => {
		const f = object(item);
		return frame(object(f.frame), f.duration, sheet);
	});
	return { kind: "sheet", file, frames, direction: tag?.direction ?? "forward" };
}

function lookup<T>(map: Map<string, T>, name: string) {
	const value = map.get(name);
	if (!value) throw new SkinError("missing_file", name);
	return value;
}

function animation(
	state: PetState,
	value: unknown,
	images: Map<string, SkinFile>,
	json: Map<string, Uint8Array>,
): SkinAnimation {
	if (typeof value === "string") {
		const file = path(value);
		lookup(images, file);
		return { kind: "image", file };
	}
	const spec = object(value),
		file = path(string(spec.sheet)),
		sheet = lookup(images, file);
	if (spec.aseprite !== undefined) {
		const data = parse(lookup(json, path(string(spec.aseprite))));
		const list = tags(data);
		const key = spec.tag === undefined ? state : string(spec.tag).toLowerCase();
		const tag = list.find((t) => t.name === key);
		valid(tag || (!list.length && spec.tag === undefined));
		return aseprite(data, file, sheet, tag);
	}
	let frames: SkinFrame[];
	if (Array.isArray(spec.frames)) {
		count(spec.frames.length);
		frames = spec.frames.map((item) => {
			const f = object(item);
			return frame(f, f.duration, sheet);
		});
	} else frames = grid(spec, sheet);
	return { kind: "sheet", file, frames, direction: direction(spec.direction) };
}

function base(name: string) {
	return name.slice(name.lastIndexOf("/") + 1).toLowerCase();
}
function stem(name: string) {
	const part = base(name);
	return part.slice(0, part.lastIndexOf(".") < 0 ? part.length : part.lastIndexOf("."));
}
function stateName(key: string) {
	return PET_STATES.find((s) => s === key);
}
function infer(images: Map<string, SkinFile>, json: Map<string, Uint8Array>) {
	const states: Partial<Record<PetState, SkinAnimation>> = {};
	const names = [...images.keys()];
	for (const file of names) {
		const state = stateName(stem(file));
		if (state) states[state] = { kind: "image", file };
	}
	for (const [name, bytes] of json) {
		const data = parse(bytes);
		const ref = data.meta === undefined ? undefined : object(data.meta).image;
		const target = ref === undefined ? undefined : base(string(ref).replaceAll("\\", "/"));
		const file = names.find((f) => base(f) === target) ?? names.find((f) => stem(f) === stem(name));
		if (!file) continue;
		for (const tag of tags(data)) {
			const state = stateName(tag.name);
			if (state && !states[state]) states[state] = aseprite(data, file, lookup(images, file), tag);
		}
	}
	return states;
}

function parse(bytes: Uint8Array) {
	try {
		return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
	} catch {
		throw new SkinError("bad_manifest");
	}
}

export async function petPackageFromFiles(files: Entry[], fallbackName: string): Promise<PetPackage> {
	const entries: Entry[] = [];
	const budget = new Budget();
	for (const input of files) {
		const name = entryName(input.name);
		if (!name) continue;
		budget.add(name, input.bytes.length);
		entries.push({ name, bytes: input.bytes });
	}
	const first = entries[0]?.name ?? "";
	const folder = first.slice(0, first.indexOf("/") + 1);
	const strip = entries.every((e) => e.name.startsWith(folder)) ? folder.length : 0;
	const images = new Map<string, SkinFile>(),
		json = new Map<string, Uint8Array>();
	let manifest: Obj | undefined;
	for (const entry of entries) {
		const name = path(entry.name.slice(strip));
		if (images.has(name) || json.has(name)) throw new SkinError("corrupt");
		if (/\.json$/i.test(name)) {
			const data = parse(entry.bytes);
			// Retain the bounded input, not dozens of expanded JSON trees.
			json.set(name, entry.bytes);
			// Aseprite's default export for pet.png is also named pet.json.
			if (name.toLowerCase() === "pet.json" && (data.states !== undefined || data.frames === undefined))
				manifest = data;
		} else images.set(name, image(name, entry.bytes));
	}
	const states: Partial<Record<PetState, SkinAnimation>> = manifest ? {} : infer(images, json);
	if (manifest) {
		valid(manifest.version === undefined || manifest.version === 1);
		const specs = object(manifest.states);
		for (const state of PET_STATES) {
			if (specs[state] !== undefined) states[state] = animation(state, specs[state], images, json);
		}
	}
	const idle = states.idle;
	if (!idle) throw new SkinError("no_idle");
	const img = lookup(images, idle.file);
	const rect = idle.kind === "sheet" ? idle.frames[0] : undefined;
	const size =
		manifest?.size === undefined
			? { width: rect?.w ?? img.width ?? 128, height: rect?.h ?? img.height ?? 128 }
			: object(manifest.size);
	const side = (v: unknown) => Math.min(512, Math.max(16, number(v)));
	const title = manifest?.name === undefined ? "" : string(manifest.name);
	const name = Array.from((title.trim() || fallbackName.trim() || "Pet").slice(0, 120))
		.slice(0, 60)
		.join("");
	const used = Object.values(states).map((a) => [a.file, lookup(images, a.file)]);
	return {
		manifest: {
			version: 1,
			name,
			size: { width: side(size.width), height: side(size.height) },
			states: { ...states, idle },
		},
		files: Object.fromEntries(used),
	};
}

export async function readPetPackage(data: Uint8Array, fallbackName: string): Promise<PetPackage> {
	return petPackageFromFiles(await unzip(data), fallbackName);
}
export function animationFor(manifest: SkinManifest, state: PetState): SkinAnimation {
	return manifest.states[state] ?? manifest.states.idle;
}
export function writePetPackage(pkg: PetPackage): Uint8Array {
	const { name, size } = pkg.manifest;
	const states: Partial<Record<PetState, unknown>> = {};
	const files = new Map<string, Uint8Array>();
	for (const state of PET_STATES) {
		const a = pkg.manifest.states[state];
		if (!a) continue;
		if (a.kind === "sheet") count(a.frames.length);
		const file = Object.hasOwn(pkg.files, a.file) ? pkg.files[a.file] : undefined;
		if (!file) throw new SkinError("missing_file", a.file);
		files.set(a.file, file.bytes);
		states[state] = a.kind === "image" ? a.file : { sheet: a.file, frames: a.frames, direction: a.direction };
	}
	const bytes = new TextEncoder().encode(JSON.stringify({ name, size, states }));
	return zip([{ name: "pet.json", bytes }, ...Array.from(files, ([name, bytes]) => ({ name, bytes }))]);
}
