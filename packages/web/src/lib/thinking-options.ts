import {
	type ConnectionState,
	type ModelInfo,
	type ModelRef,
	THINKING_LEVELS,
	type ThinkingLevel,
} from "@argonium/shared";

/** A session's SDK levels describe inference, not the backend's ability to persist a choice. */
export function canSaveMax(connection: ConnectionState | undefined): boolean {
	return connection?.status === "connected" && connection.capabilities.includes("models.maxThinking");
}

export function selectableLevels(levels: readonly ThinkingLevel[], supportsMax: boolean) {
	return supportsMax ? levels : levels.filter((level) => level !== "max");
}

/** Only trust an exact catalog match. An inherited model or ambiguous agent spec can resolve differently at runtime. */
export function thinkingOptions(
	models: readonly ModelInfo[],
	model: ModelRef | string | undefined,
	saved: ThinkingLevel | undefined,
	{ supportsMax, global = false }: { supportsMax: boolean; global?: boolean },
) {
	const supported = models.find((m) =>
		typeof model === "string"
			? `${m.provider}/${m.id}` === model.trim()
			: m.provider === model?.provider && m.id === model.id,
	)?.thinkingLevels;
	const levels = selectableLevels(global || !supported?.length ? THINKING_LEVELS : supported, supportsMax);
	const unsupported =
		saved && ((!supportsMax && saved === "max") || (supported?.length && !supported.includes(saved)))
			? saved
			: undefined;
	// Keep a stale selection visible in the trigger without offering it for new picks.
	return {
		levels: unsupported && !levels.some((level) => level === unsupported) ? [unsupported, ...levels] : levels,
		unsupported,
	};
}
