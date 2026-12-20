// Optional offline design probe. Run with Node 24+ and a trusted, installed Middle workspace.
// Only fixture JS goes into QuickJS. Remote strings never become code.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { annotation, updateMarks } from "../packages/web/src/lib/skydive-commands.ts";

if (!process.argv[2]) throw new Error("Usage: node scripts/probe-canvas.mjs <directory consuming @canvas/sdk>");
const consumer = createRequire(resolve(process.argv[2], "package.json"));
const load = (name) => import(pathToFileURL(consumer.resolve(name)).href);
const { CORE_VERSION, createBoard, splitStatements } = await load("@canvas/sdk");
const { LogBuilder, cell, input, stroke } = await load("@canvas/sdk/demos");
console.log("Middle Board Core", CORE_VERSION);

function item(items, id, kind) {
	const found = items.find((i) => i.id === id && i.k === kind);
	assert.ok(found, `Missing ${id}:${kind}`);
	return found;
}

function translated(before, after, id, dx, dy) {
	const a = item(before, id, "path").pts;
	const b = item(after, id, "path").pts;
	assert.equal(a.length, b.length);
	assert.ok(a.every((v, i) => Math.abs(b[i] - v - (i % 2 ? dy : dx)) < 1e-8));
}

async function circles(board) {
	const log = new LogBuilder();
	function turn(n, code) {
		const statements = splitStatements(code);
		board.play(statements, n);
		cell(log, n, statements);
		board.core.control({ kind: "skip" });
		return board.render(n * 1000).frame.items;
	}
	const before = turn(
		1,
		`say("看半径端点。");
		geo.point("O",0,0);
		geo.point("A",2,0);
		geo.circle(O,A,{id:"C"});
		geo.on("P",C,90);
		draw.circle([0,0],2,{id:"rim"});
		geo.on("X",C,0.25);
		geo.on("Y",rim,0.25);
		draw.ellipse([0,0],2,1,{id:"oval"});
		mark.circle(A,{id:"ring"});
		note(A,"半径端点",{id:"caption"});`,
	);
	const [x, y] = ["X", "Y"].map((id) => item(before, id, "dot").at.map((v) => Number(v.toFixed(5))));
	assert.deepEqual(x, [1.99998, 0.00873]);
	assert.deepEqual(y, [0, 2]);
	console.log("geo.on(t=0.25): circle (degrees)", x, "vs path (fraction of length)", y);
	const after = turn(2, `say("改变端点。"); geo.point("A",4,0);`);
	assert.equal(item(before, "P", "dot").at[1], 2);
	assert.equal(item(after, "P", "dot").at[1], 4);
	for (const id of ["rim", "oval"]) assert.deepEqual(item(after, id, "path"), item(before, id, "path"));
	translated(before, after, "ring", 2, 0);
	translated(before, after, "caption", 2, 0);
	const replay = await createBoard({ seed: 7 });
	try {
		replay.core.load(log.doc());
		assert.deepEqual(replay.render(0).frame.items, after);
	} finally {
		replay.dispose();
	}
	console.table(
		board.core.info(["C", "rim", "oval", "ring"]).map(({ id, kind }) => ({
			id,
			kind,
			display: "path",
			points: item(after, id, "path").pts.length / 2,
		})),
	);
	console.log("P.y: 2 → 4; ring + leader followed A; independent replay matched.");
}

function replay(board, log) {
	board.core.load(log.doc());
	return board.render(0).frame.items;
}

function screenRegion(board) {
	// Treat a synthetic box as a user-selected target for a NEW annotation, not as an inferred command.
	const frame = { width: 1280, height: 720 };
	const command = { type: "computer.box", canvas_id: "desk", drawing_id: "g", from: [640, 180], to: [960, 360] };
	const box = annotation("one", command, frame);
	assert.equal(box?.kind, "box");
	const uv = [box.from.x, box.from.y, box.to.x, box.to.y];
	assert.deepEqual(uv, [0.5, 0.25, 0.75, 0.5]);
	const log = new LogBuilder();
	log.add({ t: "user", ops: [{ op: "image.add", id: "card", asset: "blank", rect: [0, 0, 16, 9], source: "upload" }] });
	const locate = (bounds) =>
		log.add({
			t: "recognition",
			ops: [
				{ op: "image.boxes", image: "card", engine: "fixture", boxes: [{ id: "save", box: bounds, kind: "other" }] },
			],
		});
	locate(uv);
	input(log, 1);
	cell(log, 1, [
		'say("保存按钮。");',
		'const target = img("card").box("save");',
		'mark.circle(target,{id:"ring"});',
		'note(target,"保存",{id:"caption"});',
	]);
	const before = replay(board, log);
	const pts = item(before, "ring", "path").pts;
	const xs = pts.filter((_, i) => i % 2 === 0);
	const ys = pts.filter((_, i) => i % 2 === 1);
	assert.ok(Math.min(...xs) < 8 && Math.max(...xs) > 12 && Math.min(...ys) < 4.5 && Math.max(...ys) > 6.75);
	log.add({ t: "user", ops: [{ op: "move", ids: ["card"], dx: 2, dy: -1 }] });
	const moved = replay(board, log);
	translated(before, moved, "ring", 2, -1);
	translated(before, moved, "caption", 2, -1);
	locate([0, 0, 0.25, 0.25]);
	const changed = replay(board, log);
	const previous = item(moved, "ring", "path").pts;
	const fixed = item(changed, "ring", "path").pts.every((v, i) => v === previous[i]);
	console.log("Region", uv, "moved with image. Ring unchanged after replacing recognition box:", fixed);
	const clear = annotation("two", { type: "computer.annotations.clear", canvas_id: "desk", drawing_id: "g" }, frame);
	assert.equal(clear?.kind, "clear");
	assert.deepEqual(updateMarks([box], clear), []);
	assert.ok(board.snapshot().items.some((i) => i.id === "card"));
}

function erase(board) {
	const log = new LogBuilder();
	const line = stroke("s1", [
		[1, 2],
		[4, 2],
	]);
	log.add({ t: "user", ops: [{ op: "stroke.add", stroke: line }] });
	input(log, 1, undefined, { selection: ["s1"] });
	cell(log, 1, ['say("看横笔。");', 'mark.circle(sel(),{id:"ring"});', 'note(sel()[0],"横",{id:"caption"});']);
	const before = replay(board, log);
	item(before, "ring", "path");
	item(before, "caption", "text");
	log.add({ t: "user", ops: [{ op: "stroke.erase", ids: ["s1"] }] });
	const remaining = replay(board, log).map((i) => `${i.id}:${i.k}`);
	// Observations, not required behavior for future SDKs.
	console.log("After erasing the referenced stroke:", remaining);
}

const board = await createBoard({ seed: 7 });
try {
	await circles(board);
	screenRegion(board);
	erase(board);
} finally {
	board.dispose();
}
