import { expect, test, vi } from "vitest";
import { activeGatewayUrl, clearConnectionConfig, saveConnectionConfig, savedGateways } from "./connection";

test("a dev page never reuses or removes the installed gateway's connection", () => {
	const data = new Map([
		["argon.token", "original"],
		["argon.backendUrl", "ws://127.0.0.1:7979"],
		["argon.gateways", JSON.stringify([{ token: "original", url: "ws://127.0.0.1:7979" }])],
	]);
	const original = new Map(data);
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key),
	});
	try {
		expect(activeGatewayUrl()).toBeUndefined();
		expect(savedGateways()).toEqual([]);
		const dev = { token: "dev", url: "ws://127.0.0.1:7980" };
		saveConnectionConfig(dev);
		expect(activeGatewayUrl()).toBe(dev.url);
		clearConnectionConfig();
		for (const [key, value] of original) expect(data.get(key)).toBe(value);
	} finally {
		vi.unstubAllGlobals();
	}
});
