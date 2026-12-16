import { expect, it, vi } from "vitest";

vi.mock("../config.ts", () => ({ log: vi.fn() }));

it("caches a native load failure and logs it only once", async () => {
	const { log } = await import("../config.ts");
	const { loadTerminalSpawn } = await import("./terminals.ts");
	const load = vi.fn(() => {
		throw new Error("Native binary unavailable");
	});
	expect(log).not.toHaveBeenCalled();
	expect(loadTerminalSpawn(load)).toBeUndefined();
	expect(loadTerminalSpawn(load)).toBeUndefined();
	expect(load).toHaveBeenCalledTimes(1);
	expect(log).toHaveBeenCalledTimes(1);
});
