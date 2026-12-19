import type { ProtocolError } from "@argonium/shared";
import { t as translate } from "@/i18n";

/** Readable text for a fatal connection error; a version mismatch names the side to upgrade. */
export function connectionErrorText(error: ProtocolError, name: string): string {
	const mismatch = error.mismatch;
	if (error.code === "protocol_mismatch" && mismatch) {
		return mismatch.upgrade === "backend"
			? translate("connection.upgradeBackend", {
					name,
					backend: String(mismatch.backend.version),
					min: String(mismatch.client.min),
				})
			: translate("connection.upgradeClient", {
					name,
					client: String(mismatch.client.version),
					min: String(mismatch.backend.min),
				});
	}
	return error.message;
}
