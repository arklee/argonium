import * as SecureStore from "expo-secure-store";
import { describe, expect, it, vi } from "vitest";
import { forgetPairing, rememberPairing, savedPairing } from "../src/storage";

vi.mock("expo-secure-store", () => ({
	getItemAsync: vi.fn(),
	setItemAsync: vi.fn(),
	deleteItemAsync: vi.fn(),
	WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
}));

describe("device credential", () => {
	const device = { origin: "https://example.org", token: "dev_abc123.test-device" };
	it("stores only the canonical origin and device token under the same key used for restore and forget", async () => {
		const supplied = { ...device, origin: "wss://example.org/", code: "ABCD1234" };
		await rememberPairing(supplied);
		const [key, value, options] = vi.mocked(SecureStore.setItemAsync).mock.calls[0]!;
		expect(JSON.parse(value)).toEqual(device);
		expect(options?.keychainAccessible).toBe(SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY);
		vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(value);
		expect(await savedPairing()).toEqual(device);
		expect(SecureStore.getItemAsync).toHaveBeenCalledWith(key);
		await forgetPairing();
		expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(key);
		vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(null);
		expect(await savedPairing()).toBeUndefined();
	});

	it("never restores malformed data, insecure LAN origins or non-device tokens", async () => {
		for (const value of [
			"{broken",
			JSON.stringify({ ...device, origin: "http://192.168.0.2" }),
			JSON.stringify({ ...device, token: "owner-secret" }),
			JSON.stringify({ ...device, token: "dev_" }),
		]) {
			vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce(value);
			await expect(savedPairing()).rejects.toThrow();
		}
	});
});
