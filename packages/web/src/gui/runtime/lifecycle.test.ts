import { expect, it, vi } from "vitest";
import { type Definition, GuiRuntime } from "./lifecycle";

it("activates once, cancels pending loads, and cleans up a late activation without touching its replacement", async () => {
	const report = vi.fn();
	const runtime = new GuiRuntime(report);
	const log: string[] = [];
	let resolve!: (cleanup: () => void) => void;
	const old = new Promise<() => void>((done) => {
		resolve = done;
	});
	const first: Definition = {
		id: "builtin:test",
		revision: "a",
		activate: vi.fn((instance) => {
			instance.beforeCommit(() => log.push("wrong"));
			instance.onDispose(() => log.push("release"));
			return old;
		}),
	};
	runtime.sync([first]);
	runtime.sync([first]);
	expect(first.activate).toHaveBeenCalledTimes(1);
	runtime.sync([
		{
			...first,
			revision: "b",
			async activate(instance) {
				instance.beforeCommit(() => log.push("ready"));
				instance.onDispose(() => log.push("1"));
				instance.onDispose(() => log.push("2"));
				return () => log.push("3");
			},
		},
	]);
	resolve(() => log.push("late"));
	await old;
	expect(log).toEqual(["release", "ready", "late"]);
	runtime.dispose();
	runtime.dispose();
	expect(log.slice(3)).toEqual(["3", "2", "1"]);
	expect(report).not.toHaveBeenCalled();
});

it("contains activation and cleanup failures; suspension leaves committed built-ins running", async () => {
	const report = vi.fn(),
		warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const runtime = new GuiRuntime(report);
		const undo = vi.fn(),
			keep = vi.fn();
		const broken: Definition = {
			id: "builtin:broken",
			revision: "1",
			async activate(instance) {
				instance.onDispose(undo);
				instance.onDispose(() => {
					throw Error();
				});
				throw Error("fail");
			},
		};
		runtime.sync([
			broken,
			{
				id: "builtin:ok",
				revision: "1",
				async activate() {
					return keep;
				},
			},
		]);
		await Promise.resolve();
		runtime.suspend();
		expect(report).toHaveBeenCalledTimes(1);
		expect(undo).toHaveBeenCalledTimes(1);
		expect(keep).not.toHaveBeenCalled();
		runtime.dispose();
		expect(keep).toHaveBeenCalledTimes(1);
	} finally {
		warn.mockRestore();
	}
});

it("retries a failed bundled activation only after suspension and resync", async () => {
	const report = vi.fn();
	const runtime = new GuiRuntime(report);
	const error = new Error("fail");
	const activate = vi.fn(async () => undefined).mockRejectedValueOnce(error);
	const builtin = { id: "builtin:todo", revision: "bundled", activate };
	runtime.sync([builtin]);
	await Promise.resolve();
	expect(report).toHaveBeenCalledWith(builtin.id, error);
	runtime.sync([builtin]);
	expect(activate).toHaveBeenCalledOnce();
	runtime.suspend();
	runtime.sync([builtin]);
	await Promise.resolve();
	expect(activate).toHaveBeenCalledTimes(2);
	expect(report).toHaveBeenCalledOnce();
	runtime.dispose();
});

it("keeps committed modules on a transient drop, but discards expired loads and does not stall built-ins", async () => {
	const report = vi.fn();
	const runtime = new GuiRuntime(report);
	const activate = vi.fn(async () => undefined);
	const previous = { id: "builtin:previous", revision: "1", activate };
	const builtin = { id: "builtin:ui", revision: "1", activate: vi.fn(async () => undefined) };
	runtime.sync([previous]);
	await Promise.resolve();
	runtime.suspend();
	runtime.sync([previous, builtin]);
	await Promise.resolve();
	expect(builtin.activate).toHaveBeenCalledTimes(1);
	const late = vi.fn();
	const cancel: Definition = {
		id: "builtin:next",
		revision: "1",
		async activate(instance) {
			instance.dispose();
			return late;
		},
	};
	runtime.sync([previous, builtin, cancel]);
	await Promise.resolve();
	expect(late).toHaveBeenCalledOnce();
	expect(activate).toHaveBeenCalledOnce();
	runtime.sync([previous, builtin, { ...cancel, activate }]);
	await Promise.resolve();
	expect(activate).toHaveBeenCalledTimes(2);
	expect(report).not.toHaveBeenCalled();
	runtime.dispose();
});
