import * as SecureStore from "expo-secure-store";
import { type Pairing, pairing } from "./remote";

const key = "argonium.direct.v1";

export async function savedPairing() {
	const raw = await SecureStore.getItemAsync(key);
	if (!raw) return;
	const { origin, token } = JSON.parse(raw);
	return pairing(origin, token);
}

export function rememberPairing({ origin, token }: Pairing) {
	return SecureStore.setItemAsync(key, JSON.stringify(pairing(origin, token)), {
		keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
	});
}

export function forgetPairing() {
	return SecureStore.deleteItemAsync(key);
}
