/**
 * Update check: read a small JSON feed (`{ "version": "1.2.3", "url": "https://…", "notes": "…" }`) and tell
 * whether it names a newer version. Nothing is downloaded or installed from here: the app opens `url` in the
 * browser. Installing in place needs signed builds, which is a later step.
 */

const parse = (version) => {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? "").trim());
	return match ? match.slice(1).map(Number) : undefined;
};

/** Whether `latest` is a newer release than `current`; false when either is not `major.minor.patch`. */
export function isNewer(latest, current) {
	const a = parse(latest);
	const b = parse(current);
	if (!a || !b) return false;
	for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
	return false;
}

/** What the feed offers, or the reason it could not be read. Only https download pages are accepted. */
export async function checkFeed(feed, current) {
	try {
		const response = await fetch(feed, {
			signal: AbortSignal.timeout(10_000),
			headers: { accept: "application/json" },
		});
		if (!response.ok) return { error: `The update feed answered ${response.status}.` };
		const body = await response.json();
		if (!parse(body?.version)) return { error: "The update feed names no version." };
		const url = typeof body.url === "string" && /^https:\/\//.test(body.url) ? body.url : undefined;
		return {
			current,
			latest: String(body.version).replace(/^v/, ""),
			available: isNewer(body.version, current),
			...(url ? { url } : {}),
			...(typeof body.notes === "string" ? { notes: body.notes.slice(0, 2000) } : {}),
		};
	} catch (error) {
		return { error: `The update feed could not be read: ${error instanceof Error ? error.message : String(error)}` };
	}
}
