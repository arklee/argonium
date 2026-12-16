/** Badge colors for subagent definitions (`color` frontmatter): named colors or `#rrggbb`. */
const NAMED: Record<string, string> = {
	red: "#ef4444",
	blue: "#3b82f6",
	green: "#22c55e",
	yellow: "#eab308",
	purple: "#a855f7",
	orange: "#f97316",
	pink: "#ec4899",
	cyan: "#06b6d4",
	amber: "#f59e0b",
	teal: "#14b8a6",
	indigo: "#6366f1",
	gray: "#6b7280",
	grey: "#6b7280",
	slate: "#64748b",
	rose: "#f43f5e",
	lime: "#84cc16",
	violet: "#8b5cf6",
	fuchsia: "#d946ef",
};

export const AGENT_COLOR_NAMES = ["red", "orange", "yellow", "green", "teal", "cyan", "blue", "purple", "pink", "gray"];

/** CSS color for a definition's `color`, or undefined when unset or invalid. */
export function agentColor(color: string | undefined): string | undefined {
	if (!color) return undefined;
	const value = color.trim().toLowerCase();
	if (/^#[0-9a-f]{6}$/.test(value)) return value;
	return NAMED[value];
}

/** Black or white text, whichever reads better on the given `#rrggbb` background. */
export function agentColorText(hex: string): string {
	const n = Number.parseInt(hex.slice(1), 16);
	const lin = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
	return l > 0.179 ? "#000000" : "#ffffff";
}
