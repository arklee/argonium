import type { AgentClient } from "@argonium/shared";
import { GuiError } from "./lifecycle";

/** A hash pins the fetched bytes to a declaration; it does not confer trust. */
export async function readClientCode(
	client: AgentClient,
	target: { namespace: string; sessionId?: string },
	kind: "module" | "script",
	expected: string,
) {
	const { namespace, sessionId } = target;
	const { hash, code } = await client.request("extensions.clientModule", {
		namespace,
		...(sessionId === undefined ? {} : { sessionId }),
		kind,
	});
	if (hash !== expected) throw new GuiError("stale");
	if (typeof code !== "string") throw new GuiError("invalid");
	const bytes = new TextEncoder().encode(code);
	if (bytes.length > 2 * 1024 * 1024) throw new GuiError("invalid");
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
	if (hex !== expected) throw new GuiError("invalid", "GUI module hash mismatch");
	return code;
}

export async function importClient(code: string): Promise<unknown> {
	const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
	try {
		return (await import(/* @vite-ignore */ url)).default;
	} finally {
		URL.revokeObjectURL(url);
	}
}
