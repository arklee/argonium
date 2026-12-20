import { type ShareReport, skydiveResults } from "./skydive";

// One bounded diagnostic, not a transcript. Never store an exception, provider,
// session identifier, SDP, media or even the title of the selected window.
const key = "argonium.skydive.lastEnd";
export function saveShareReport({ result, seconds, recoveries }: ShareReport) {
	const record = { result, seconds, recoveries, time: Date.now() };
	try {
		localStorage.setItem(key, JSON.stringify(record));
	} catch {
		// Storage may be disabled in a private WebView.
	}
	return record;
}

export function lastShareReport(): (ShareReport & { time: number }) | undefined {
	try {
		const record = JSON.parse(localStorage.getItem(key) ?? "null");
		if (!record) return;
		const { result, seconds, recoveries, time } = record;
		if (
			!skydiveResults.includes(result) ||
			![seconds, recoveries, time].every((n) => Number.isSafeInteger(n) && n >= 0)
		)
			return;
		if (Date.now() - time > 86_400_000) {
			clearShareReport();
			return;
		}
		return { result, seconds, recoveries, time };
	} catch {
		return;
	}
}

export function clearShareReport() {
	try {
		localStorage.removeItem(key);
	} catch {
		// Private WebView.
	}
}
