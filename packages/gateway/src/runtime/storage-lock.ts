import { realpath } from "node:fs/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { processLock } from "@earendil-works/chord/workers";

// A replacement worker can briefly overlap the previous writer during shutdown.
const HANDOVER_MS = 2_000;

/** The gateway guards identity files across restarts. The execution owner separately guards
 * the database and job recovery until its stores have closed, even if the parent dies. */
export async function acquireStorageLock(
	home: string,
	owner: "storage" | "gateway" = "storage",
): Promise<() => Promise<void>> {
	const controller = new AbortController();
	const context = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
	let timer: ReturnType<typeof setTimeout>;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			const error = new Error(
				`Timed out waiting for the Argonium ${owner} lock at ${home}. Another gateway may be running.`,
			);
			controller.abort(error);
			reject(error);
		}, HANDOVER_MS);
	});
	const acquire = async () => {
		const path = await realpath(home);
		const lock = await processLock(`argonium:${owner}:${path}`, context);
		// Binding the OS listener can finish after cancellation. Only its owner may release it.
		if (controller.signal.aborted) {
			await lock.release();
			throw controller.signal.reason;
		}
		// Chord memoizes the release promise, including concurrent calls.
		return () => lock.release();
	};
	try {
		return await Promise.race([acquire(), deadline]);
	} finally {
		clearTimeout(timer!);
	}
}
