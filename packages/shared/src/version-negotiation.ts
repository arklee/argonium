import type { ProtocolMismatch } from "./protocol.ts";

/** Undefined means the supported inclusive ranges overlap. */
export function protocolMismatch(
	backend: { version: number; min: number },
	client: { version: number; min: number },
): ProtocolMismatch | undefined {
	if (client.min <= backend.version && backend.min <= client.version) return undefined;
	return { backend, client, upgrade: client.min > backend.version ? "backend" : "client" };
}
