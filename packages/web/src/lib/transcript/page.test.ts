import type { TranscriptItem } from "@argonium/shared";
import { expect, it } from "vitest";
import { projectSegments } from "./build";
import { isPrepend, pageStart, transcriptPage } from "./page";
import { projectRows } from "./rows";

const user = (i: number): TranscriptItem => ({
	kind: "user",
	id: `u${i}`,
	text: `prompt ${i}`,
	imageCount: 0,
	timestamp: i,
});
const reply = (i: number): TranscriptItem => ({
	kind: "assistant",
	id: `a${i}`,
	blocks: [{ type: "text", text: `answer ${i}` }],
	streaming: false,
	timestamp: i,
});

it("includes preamble rows with the oldest page and never pages assistant-only history", () => {
	expect(pageStart([])).toBe(0);
	expect(pageStart(Array.from({ length: 200 }, (_, i) => reply(i)))).toBe(0);
	const items = [reply(-1), ...Array.from({ length: 80 }, (_, i) => user(i))];
	expect(pageStart(items)).toBe(0);
	expect(pageStart([...items, user(80)])).toBe(2);
});

it("prepends complete turns without losing rows, splitting replies or changing message identities", () => {
	const items = [reply(-1), ...Array.from({ length: 173 }, (_, i) => [user(i), reply(i * 2), reply(i * 2 + 1)]).flat()];
	const rows = (start: number) => {
		const page = projectSegments(items.slice(start), {}, { running: true, isPinned: () => false });
		const first = page.segments[0];
		if (start) expect(first?.type === "item" && first.item).toBe(items[start]);
		return projectRows(page.segments).rows;
	};
	const last = pageStart(items);
	const middle = pageStart(items, last);
	expect(transcriptPage(items)).toEqual({ start: last, omitted: 93 });
	expect(transcriptPage(items, last)).toEqual({ start: middle, omitted: 13 });
	expect(transcriptPage(items, middle)).toEqual({ start: 0, omitted: 0 });
	expect([items[last]?.id, items[middle]?.id, pageStart(items, middle)]).toEqual(["u93", "u13", 0]);
	const recent = rows(last);
	const expanded = rows(middle);
	expect(isPrepend(recent, expanded)).toBe(true);
	expect(isPrepend(expanded, rows(0))).toBe(true);
	expect(isPrepend(recent, [...expanded, { kind: "status", key: "status", status: { type: "working" } }])).toBe(false);
	expect(isPrepend(recent, recent)).toBe(false);
});
