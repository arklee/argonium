// Picture pixels refer to the encoded video, not CSS pixels or Retina points.
export interface Frame {
	width: number;
	height: number;
}
type Point = { x: number; y: number };
interface Scope {
	id: string;
	drawing_id?: string;
	canvas_id?: string;
}
export type Mark = Scope &
	(
		| { kind: "target"; at: Point }
		| { kind: "label"; at: Point; text: string }
		| { kind: "box" | "line"; from: Point; to: Point }
	);
export type Annotation = Mark | (Scope & { kind: "clear" });
export type Command = Record<string, unknown> & { type: string };
interface Ready {
	command_id: string;
	command: Command;
}

// Validate the whole batch before applying any effects. Never replay an ID.
export function readyCommands(updates: unknown, seen: Set<string>): Ready[] | undefined {
	if (!Array.isArray(updates) || updates.length > 128) return;
	const ready = [];
	for (const update of updates) {
		if (update?.op !== "ready") continue;
		const { command_id, command } = update;
		if (
			typeof command_id !== "string" ||
			!command_id ||
			command_id.length > 128 ||
			typeof command?.type !== "string" ||
			seen.has(command_id) ||
			seen.size >= 4096
		)
			return;
		seen.add(command_id);
		ready.push({ command_id, command });
	}
	return ready;
}

function point(value: unknown, frame: Frame): Point | undefined {
	if (!Array.isArray(value) || value.length !== 2) return;
	const [x, y] = value;
	if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > frame.width || y > frame.height) return;
	return { x: x / frame.width, y: y / frame.height };
}

export function annotation(id: string, command: Command, frame: Frame): Annotation | undefined {
	const { drawing_id, canvas_id, type, text } = command;
	if (drawing_id !== undefined && (typeof drawing_id !== "string" || !drawing_id || drawing_id.length > 128)) return;
	if (canvas_id !== undefined && (typeof canvas_id !== "string" || !canvas_id || canvas_id.length > 128)) return;
	const scope = { id, drawing_id, canvas_id };
	if (type === "computer.annotations.clear") return { ...scope, kind: "clear" };
	if (type === "computer.label" && typeof text === "string" && text.trim()) {
		const at = point(command.at, frame);
		if (at) return { ...scope, kind: "label", at, text: text.slice(0, 240) };
	}
	if (type !== "computer.box" && type !== "computer.line") return;
	const from = point(command.from, frame);
	const to = point(command.to, frame);
	if (from && to) return { ...scope, kind: type === "computer.box" ? "box" : "line", from, to };
}

export function updateMarks(marks: Mark[], change: Annotation): Mark[] {
	if (change.kind !== "clear") return [...marks.slice(-31), change];
	return marks.filter(
		(m) =>
			(change.canvas_id !== undefined && m.canvas_id !== change.canvas_id) ||
			(change.drawing_id !== undefined && m.drawing_id !== change.drawing_id),
	);
}

function absolute(axis: unknown) {
	if (axis && typeof axis === "object" && "absolute" in axis && Object.keys(axis).length === 1) return axis.absolute;
}

// A click alone is ambiguous: the user may have moved since the previous batch.
// Only accept one absolute move, optionally immediately followed by a left click.
export function pointerRequest(commands: Ready[], frame: Frame) {
	const [move, click] = commands;
	if (commands.length > 2 || move?.command.type !== "computer.move") return;
	if (
		click &&
		(click.command.type !== "computer.click" ||
			click.command.button !== "left" ||
			Object.keys(click.command).some((key) => key !== "type" && key !== "button"))
	)
		return;
	const at = point([absolute(move.command.x), absolute(move.command.y)], frame);
	if (!at || at.x >= 1 || at.y >= 1) return;
	return { ...at, action: click ? ("click" as const) : ("move" as const), aspect: frame.width / frame.height };
}
