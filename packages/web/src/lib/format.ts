import { isKnownThinkingLevel, type ProjectPrefs, type SessionSummary } from "@argonium/shared";
import { getLanguage, t } from "@/i18n";
import { FOLDERLESS } from "@/lib/folderless";

export function basename(path: string): string {
	const trimmed = path.replace(/[/\\]+$/, "");
	const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return index === -1 ? trimmed : trimmed.slice(index + 1) || trimmed;
}

/** A project's name: its alias, else its folder name. `target` may be FOLDERLESS (lib/folderless.ts). */
export function projectTitle(target: string, projects?: readonly ProjectPrefs[]): string {
	if (target === FOLDERLESS) return t("common.noFolder");
	const alias = projects?.find((p) => p.cwd === target)?.name?.trim();
	if (alias) return alias;
	return basename(target) || target;
}

export function dirname(path: string): string {
	const trimmed = path.replace(/[/\\]+$/, "");
	const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	if (index <= 0) return index === 0 ? "/" : "";
	return trimmed.slice(0, index);
}

/** Show a backend path relative to the backend's home directory. Display only; never used for IO. */
export function displayPath(path: string, homeDir?: string): string {
	if (homeDir && (path === homeDir || path.startsWith(`${homeDir}/`))) return `~${path.slice(homeDir.length)}`;
	return path;
}

/** Keep Markdown targets out of compact titles. The rename editor still receives the original name. */
export function titleText(title: string): string {
	return title.replace(/!?\[([^\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1");
}

export function sessionTitle(session: Pick<SessionSummary, "name" | "firstMessage">): string {
	if (session.name) return titleText(session.name);
	const first = titleText(session.firstMessage.trim().split("\n")[0] ?? "");
	return first ? first.slice(0, 80) : t("common.untitledSession");
}

export function relativeTime(epochMs: number, now = Date.now()): string {
	const seconds = Math.round((now - epochMs) / 1000);
	if (seconds < 60) return t("format.justNow");
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return t("format.relativeMinute", { value: minutes });
	const hours = Math.round(minutes / 60);
	if (hours < 24) return t("format.relativeHour", { value: hours });
	const days = Math.round(hours / 24);
	if (days < 30) return t("format.relativeDay", { value: days });
	return new Intl.DateTimeFormat(getLanguage()).format(epochMs);
}

// Constructing Intl.NumberFormat is expensive and these run on every render of usage meters.
const numberFormats = new Map<string, Intl.NumberFormat>();

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
	const language = getLanguage();
	const key = `${language}|${options ? JSON.stringify(options) : ""}`;
	let format = numberFormats.get(key);
	if (!format) {
		format = new Intl.NumberFormat(language, options);
		numberFormats.set(key, format);
	}
	return format.format(value);
}

export function formatPercent(percent: number, maximumFractionDigits = 0): string {
	return formatNumber(percent / 100, { style: "percent", maximumFractionDigits });
}

export function formatCurrency(value: number): string {
	return formatNumber(value, {
		style: "currency",
		currency: "USD",
		currencyDisplay: "narrowSymbol",
		minimumFractionDigits: 3,
		maximumFractionDigits: 3,
	});
}

const compactTokens0 = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 0 });
const compactTokens1 = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function formatTokens(n: number): string {
	if (n < 1000) return formatNumber(n);
	// Pin to "en" so token counts use K/M across all locales instead of locale units like 万/亿.
	return (n < 10_000 || n >= 1_000_000 ? compactTokens1 : compactTokens0).format(n);
}

export function formatDuration(ms: number): string {
	if (ms < 1000) return t("format.milliseconds", { value: ms });
	const seconds = ms / 1000;
	if (seconds < 60)
		return t("format.seconds", {
			value: formatNumber(seconds, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
		});
	const rounded = Math.round(seconds);
	return t("format.minutesAndSeconds", { minutes: Math.floor(rounded / 60), seconds: rounded % 60 });
}

/** Elapsed wall time in whole units: 42s, 3m 05s, 1h 02m. */
export function formatElapsed(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	if (total < 60) return t("format.seconds", { value: String(total) });
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	if (hours > 0) return t("format.hoursAndMinutes", { hours, minutes });
	return t("format.minutesAndSeconds", { minutes, seconds: total % 60 });
}

export function thinkingLevelLabel(level: string, translate: typeof t): string {
	return isKnownThinkingLevel(level) ? translate(`thinking.${level}`) : level;
}

export function thinkingPreferenceLabel(
	level: string,
	translate: typeof t,
	supportsMax: boolean,
	unsupported?: string,
): string {
	if (!supportsMax && level === "max") return translate("thinking.maxRequiresUpgrade");
	const label = thinkingLevelLabel(level, translate);
	return level === unsupported ? translate("thinking.unsupported", { level: label }) : label;
}

/** "12.3 MB"-style sizes (decimal units, like the download sizes people see elsewhere). */
export function formatBytes(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	const units = ["kB", "MB", "GB"];
	let value = bytes / 1000;
	let unit = 0;
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1000;
		unit++;
	}
	return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
