import type { AgentClient } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { type Definition, GuiRuntime } from "./lifecycle";
import { readClientCode } from "./module";

it("activates once, cancels pending loads, and cleans up a late activation without touching its replacement", async () => {
	const report = vi.fn();
	const runtime = new GuiRuntime(report);
	const log: string[] = [];
	let resolve!: (cleanup: () => void) => void;
	const old = new Promise<() => void>((done) => {
		resolve = done;
	});
	const first: Definition = {
		id: "ext:test",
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

it("contains activation and cleanup failures; revoking trust leaves built-ins running", async () => {
	const report = vi.fn(),
		warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const runtime = new GuiRuntime(report);
		const undo = vi.fn(),
			whenOff = vi.fn(),
			keep = vi.fn();
		const broken: Definition = {
			id: "ext:broken",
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
				id: "ext:ok",
				revision: "1",
				async activate() {
					return whenOff;
				},
			},
			{
				id: "builtin:ok",
				revision: "1",
				async activate() {
					return keep;
				},
			},
		]);
		await Promise.resolve();
		runtime.suspend(false);
		expect(report).toHaveBeenCalledTimes(1);
		expect(undo).toHaveBeenCalledTimes(1);
		expect(whenOff).toHaveBeenCalledTimes(1);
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
	runtime.suspend(true);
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
	const previous = { id: "ext:previous", revision: "1", activate };
	const builtin = { id: "builtin:ui", revision: "1", activate: vi.fn(async () => undefined) };
	runtime.sync([previous]);
	await Promise.resolve();
	runtime.suspend(true);
	runtime.sync([builtin], true);
	await Promise.resolve();
	expect(builtin.activate).toHaveBeenCalledTimes(1);
	const late = vi.fn();
	const cancel: Definition = {
		id: "ext:next",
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

it("checks both declared and actual SHA-256 before using scripts or modules", async () => {
	const hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
	let code = "abc";
	const client = { request: async () => ({ hash, code }) } as unknown as AgentClient;
	const target = { namespace: "author.demo" };
	expect(await readClientCode(client, target, "module", hash)).toBe(code);
	await expect(readClientCode(client, target, "module", "old")).rejects.toMatchObject({ code: "stale" });
	code = "xyz";
	await expect(readClientCode(client, target, "script", hash)).rejects.toMatchObject({ code: "invalid" });
});
