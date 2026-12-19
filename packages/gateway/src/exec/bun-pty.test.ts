import { constants } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { bunPty } from "./bun-pty.ts";

function fixture() {
	const terminal = { close: vi.fn(), write: vi.fn(), resize: vi.fn() };
	const child = { pid: 123, terminal, kill: vi.fn() };
	let hooks!: Parameters<Parameters<typeof bunPty>[0]["spawn"]>[1];
	const start = bunPty({
		Terminal: class {},
		spawn(_, options) {
			hooks = options;
			return child;
		},
	});
	const pty = start("sh", [], { env: {}, name: "xterm", cwd: "/", cols: 80, rows: 24 });
	return { pty, hooks, child, terminal };
}

afterEach(() => vi.useRealTimers());

it("drains split UTF-8 and late data before reporting the process status once", async () => {
	const { pty, hooks, child, terminal } = fixture();
	const data = Buffer.from("终端");
	hooks.terminal.data(terminal, data.subarray(0, 4));
	const events: unknown[] = [];
	pty.onData((text) => events.push(text));
	pty.onExit((exit) => events.push(exit));
	hooks.onExit(child, 7, null);
	hooks.terminal.data(terminal, data.subarray(4));
	hooks.terminal.exit();
	await Promise.resolve();
	expect(events).toEqual(["终", "端", { exitCode: 7 }]);
	expect(terminal.close).toHaveBeenCalledTimes(1);
	expect(() => pty.write("late")).toThrow();
});

it("preserves signal status even when EOF comes first and listeners attach late", async () => {
	const { pty, hooks, child } = fixture();
	hooks.terminal.exit();
	hooks.onExit(child, null, "SIGINT");
	await Promise.resolve();
	const exit = vi.fn();
	pty.onExit(exit);
	expect(exit).toHaveBeenCalledWith({ exitCode: 0, signal: constants.signals.SIGINT });
});

it("bounds the drain when descendants hold the PTY and ignores subsequent EOF", async () => {
	vi.useFakeTimers();
	const { pty, hooks, child, terminal } = fixture();
	const exit = vi.fn();
	pty.onExit(exit);
	hooks.onExit(child, 0, null);
	vi.advanceTimersByTime(1000);
	hooks.terminal.exit();
	await Promise.resolve();
	expect(exit).toHaveBeenCalledTimes(1);
	expect(terminal.close).toHaveBeenCalledTimes(1);
});
