import { gatewayFetch } from "../proxy.ts";
import { RequestError } from "../server.ts";

export class ServiceHttpError extends RequestError {
	constructor(readonly status: number) {
		super("bad_request", `Service returned HTTP ${status}. Check the selected endpoint, key and quota.`);
	}
}

export function deadline(ms: number, signal?: AbortSignal) {
	const timeout = AbortSignal.timeout(ms);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Never relay provider errors or request headers through the transcript or RPC. */
export async function requestJson(
	url: string,
	headers: Record<string, string>,
	body: unknown,
	signal: AbortSignal,
	limit = 4 * 1024 * 1024,
): Promise<unknown> {
	try {
		const form = body instanceof FormData;
		const res = await gatewayFetch(url, {
			signal,
			redirect: "error",
			method: body === undefined ? "GET" : "POST",
			headers: form || body === undefined ? headers : { ...headers, "content-type": "application/json" },
			body: form ? body : JSON.stringify(body),
		});
		if (!res.ok || !res.body) {
			await res.body?.cancel();
			throw new ServiceHttpError(res.status);
		}
		const reader = res.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.length;
			if (size > limit) {
				await reader.cancel();
				throw new RequestError("bad_request", "Service response too large.");
			}
			chunks.push(value);
		}
		return JSON.parse(Buffer.concat(chunks).toString());
	} catch (e) {
		if (e instanceof RequestError) throw e;
		throw new RequestError(
			"bad_request",
			signal.aborted
				? "Service request cancelled or timed out."
				: "Service did not return a valid response. Check the connection and endpoint.",
		);
	}
}
