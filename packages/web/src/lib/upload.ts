/**
 * Upload a local file to the backend machine. Uses the chunked methods when the backend announces
 * "upload.chunked", so a large file over a slow remote link never blocks the connection as one
 * frame; one chunk in flight at a time is the backpressure. Older backends get files.upload.
 */

import { type AgentClient, AgentClientError } from "@argonium/shared";

const MAX_ATTEMPTS_PER_CHUNK = 4;

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
	return btoa(binary);
}

async function sha256Hex(blob: Blob): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A conflict means the backend has a different byte count (e.g. a chunk landed before a reconnect). */
function receivedFromConflict(error: unknown): number | undefined {
	if (!(error instanceof AgentClientError) || error.code !== "conflict") return undefined;
	const match = /received=(\d+)/.exec(error.message);
	return match ? Number(match[1]) : undefined;
}

export async function uploadFile(
	client: AgentClient,
	file: File,
	onProgress?: (sent: number, total: number) => void,
): Promise<{ path: string }> {
	if (!client.hasCapability("upload.chunked")) {
		const data = toBase64(new Uint8Array(await file.arrayBuffer()));
		return client.request("files.upload", { name: file.name, data });
	}
	const { uploadId, chunkSize } = await client.request("files.uploadBegin", { name: file.name, size: file.size });
	try {
		let offset = 0;
		let attempts = 0;
		while (offset < file.size) {
			const chunk = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
			try {
				// A dropped connection rejects this; the retry waits in the client's queue until it reconnects.
				const { received } = await client.request("files.uploadChunk", {
					uploadId,
					offset,
					data: toBase64(chunk),
				});
				offset = received;
				attempts = 0;
			} catch (error) {
				const received = receivedFromConflict(error);
				const retryable =
					received !== undefined ||
					(error instanceof AgentClientError && (error.code === "disconnected" || error.code === "timeout"));
				if (!retryable || ++attempts >= MAX_ATTEMPTS_PER_CHUNK) throw error;
				if (received !== undefined) offset = received;
			}
			onProgress?.(offset, file.size);
		}
		return await client.request("files.uploadCommit", { uploadId, sha256: await sha256Hex(file) });
	} catch (error) {
		void client.request("files.uploadAbort", { uploadId }).catch(() => undefined);
		throw error;
	}
}
