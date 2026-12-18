import type { TranscriptItem, UsageInfo } from "@argonium/shared";
import { cacheHitPercent, sessionUsage } from "./tree-stats";

/** One user submission may involve several model requests separated by tool calls. */
export function turnUsage(items: readonly TranscriptItem[]) {
	const start = items.findLastIndex((item) => item.kind === "user");
	return sessionUsage(start < 0 ? items : items.slice(start + 1));
}

export function inputTokens(usage: UsageInfo) {
	return usage.input + usage.cacheRead + usage.cacheWrite;
}
export function hitPercent(usage: UsageInfo) {
	return inputTokens(usage) > 0 ? (cacheHitPercent(usage) ?? 0) : undefined;
}
