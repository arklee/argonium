import { SkinError } from "./types";

export interface Entry {
	name: string;
	bytes: Uint8Array;
}
export const MiB = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function check(ok: boolean): asserts ok {
	if (!ok) throw new SkinError("corrupt");
}

export function path(name: string) {
	const value = name.replaceAll("\\", "/");
	check(!value.startsWith("/") && !/^[a-z]:/i.test(value) && !value.includes("\0"));
	const segments = value.split("/");
	check(!segments.includes(".."));
	return segments.filter((s) => s && s !== ".").join("/");
}

export function entryName(raw: string) {
	const name = path(raw);
	if (/[\\/]$/.test(raw) || /(^|\/)__MACOSX\//.test(name) || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name))
		return "";
	check(!!name);
	return name;
}

export class Budget {
	private count = 0;
	private total = 0;
	add(name: string, size: number) {
		if (++this.count > 64) throw new SkinError("too_many_files");
		this.total += size;
		if (size > 8 * MiB || this.total > 32 * MiB || (/\.json$/i.test(name) && size > MiB))
			throw new SkinError("too_large");
	}
}

const table = Uint32Array.from({ length: 256 }, (_, c) => {
	for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
	return c;
});
function crc32(bytes: Uint8Array) {
	let crc = -1;
	for (const byte of bytes) crc = (crc >>> 8) ^ (table[(crc ^ byte) & 255] ?? 0);
	return (crc ^ -1) >>> 0;
}

async function inflate(input: Uint8Array, size: number) {
	const stream = new Blob([input.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
	const reader = stream.getReader();
	const bytes = new Uint8Array(size);
	let offset = 0;
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		if (offset + value.length > size) {
			await reader.cancel().catch(() => {});
			throw new SkinError("too_large");
		}
		bytes.set(value, offset);
		offset += value.length;
	}
	check(offset === size);
	return bytes;
}

export async function unzip(data: Uint8Array): Promise<Entry[]> {
	if (data.length > 10 * MiB) throw new SkinError("too_large");
	const view = new DataView(data.buffer, data.byteOffset, data.length);
	const u16 = (i: number) => view.getUint16(i, true);
	const u32 = (i: number) => view.getUint32(i, true);
	let end = data.length - 22;
	const min = Math.max(0, data.length - 65557);
	while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.length)) end--;
	if (end < min) throw new SkinError(data.length >= 4 && u32(0) === 0x04034b50 ? "corrupt" : "not_zip");
	try {
		const count = u16(end + 10);
		let pos = u32(end + 16);
		const central = pos;
		check(u32(end + 4) === 0 && count === u16(end + 8) && count !== 65535 && central + u32(end + 12) === end);
		const result: Entry[] = [];
		const ranges: [number, number][] = [];
		const budget = new Budget();
		for (let i = 0; i < count; i++) {
			check(pos + 46 <= end && u32(pos) === 0x02014b50 && u16(pos + 34) === 0);
			const method = u16(pos + 10),
				crc = u32(pos + 16),
				packed = u32(pos + 20),
				size = u32(pos + 24);
			const length = u16(pos + 28),
				local = u32(pos + 42),
				flags = u16(pos + 8);
			check(size !== 0xffffffff && packed !== 0xffffffff && local + 30 <= central);
			const raw = data.subarray(pos + 46, pos + 46 + length);
			const extraEnd = pos + 46 + length + u16(pos + 30);
			for (let field = pos + 46 + length; field < extraEnd; ) {
				check(field + 4 <= extraEnd && u16(field) !== 1); // ZIP64
				field += 4 + u16(field + 2);
				check(field <= extraEnd);
			}
			pos += 46 + length + u16(pos + 30) + u16(pos + 32);
			check(pos <= end);
			const name = entryName(decoder.decode(raw));
			if (!name) continue;
			budget.add(name, size);
			check(u32(local) === 0x04034b50);
			if ((flags | u16(local + 6)) & 1 || (method !== 0 && method !== 8))
				throw new SkinError("unsupported_compression");
			check(u16(local + 8) === method && u16(local + 26) === length && raw.every((b, j) => data[local + 30 + j] === b));
			const start = local + 30 + length + u16(local + 28);
			check(start + packed <= central && (method !== 0 || packed === size));
			check(ranges.every(([a, b]) => start + packed <= a || local >= b));
			ranges.push([local, start + packed]);
			const input = data.subarray(start, start + packed);
			const bytes = method === 0 ? input.slice() : await inflate(input, size);
			check(crc32(bytes) === crc);
			// Bit 3 moves sizes and CRC from the local header into a data descriptor.
			if (!(flags & 8)) check(u32(local + 14) === crc && u32(local + 18) === packed && u32(local + 22) === size);
			result.push({ name, bytes });
		}
		check(pos === end);
		return result;
	} catch (error) {
		if (error instanceof SkinError) throw error;
		throw new SkinError("corrupt");
	}
}

export function zip(entries: Entry[]) {
	const budget = new Budget();
	let total = 22;
	const records = entries.map(({ name, bytes }) => {
		budget.add(name, bytes.length);
		const label = encoder.encode(name);
		total += 76 + 2 * label.length + bytes.length;
		if (label.length > 65535 || total > 10 * MiB) throw new SkinError("too_large");
		return { label, bytes };
	});
	const data = new Uint8Array(total);
	const view = new DataView(data.buffer);
	const put16 = (i: number, n: number) => view.setUint16(i, n, true);
	const put32 = (i: number, n: number) => view.setUint32(i, n, true);
	let local = 0;
	const central = records.reduce((n, r) => n + 30 + r.label.length + r.bytes.length, 0);
	let pos = central;
	for (const { label, bytes } of records) {
		put32(local, 0x04034b50);
		put16(local + 4, 20);
		put16(local + 6, 0x800);
		put16(local + 12, 33); // DOS date 1980-01-01
		put32(local + 14, crc32(bytes));
		put32(local + 18, bytes.length);
		put32(local + 22, bytes.length);
		put16(local + 26, label.length);
		data.set(label, local + 30);
		data.set(bytes, local + 30 + label.length);
		put32(pos, 0x02014b50);
		put16(pos + 4, 20);
		data.copyWithin(pos + 6, local + 4, local + 30);
		put32(pos + 42, local);
		data.set(label, pos + 46);
		local += 30 + label.length + bytes.length;
		pos += 46 + label.length;
	}
	put32(pos, 0x06054b50);
	put16(pos + 8, records.length);
	put16(pos + 10, records.length);
	put32(pos + 12, pos - central);
	put32(pos + 16, central);
	return data;
}
