import { useState } from "react";

const ICON_PALETTE: Record<string, { bg: string; fg: string; label: string }> = {
	"workbuddy-color": { bg: "#10b981", fg: "#ffffff", label: "WB" },
	zcode: { bg: "#18181b", fg: "#ffffff", label: "Z" },
	qoder: { bg: "#3f3f46", fg: "#ffffff", label: "Q" },
	opencode: { bg: "#27272a", fg: "#ffffff", label: "OC" },
	"kiro-color": { bg: "#7c3aed", fg: "#ffffff", label: "K" },
	xai: { bg: "#18181b", fg: "#ffffff", label: "X" },
	cursor: { bg: "#27272a", fg: "#ffffff", label: "C" },
	devin: { bg: "#0284c7", fg: "#ffffff", label: "D" },
	zed: { bg: "#2563eb", fg: "#ffffff", label: "Z" },
	factory: { bg: "#ea580c", fg: "#ffffff", label: "F" },
	commandcode: { bg: "#0f766e", fg: "#ffffff", label: "CC" },
	mimocode: { bg: "#f97316", fg: "#ffffff", label: "Mi" },
};

const FALLBACK_COLORS = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#dc2626", "#0891b2", "#4f46e5"];

function hashColor(key: string): string {
	let sum = 0;
	for (let i = 0; i < key.length; i++) sum = (sum * 31 + key.charCodeAt(i)) >>> 0;
	return FALLBACK_COLORS[sum % FALLBACK_COLORS.length] ?? "#2563eb";
}

/** A plugin picture from its manifest/catalog, else a palette tile with its initials. */
export function PluginIcon({
	icon,
	iconUrl,
	displayName,
	size = 36,
}: {
	icon?: string;
	iconUrl?: string;
	displayName?: string;
	size?: number;
}) {
	const [failedUrl, setFailedUrl] = useState<string>();
	const sizeStyle = { width: `${size}px`, height: `${size}px` };
	const url = iconUrl ?? (icon && /^(https:\/\/|data:image\/)/i.test(icon) ? icon : undefined);
	const failed = !!url && failedUrl === url;

	if (url && !failed) {
		return (
			<div
				style={sizeStyle}
				className="flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted"
			>
				<img src={url} alt={displayName ?? ""} onError={() => setFailedUrl(url)} className="size-full object-contain" />
			</div>
		);
	}

	const preset = icon ? ICON_PALETTE[icon] : undefined;
	const bg = preset?.bg ?? hashColor(displayName ?? icon ?? "plugin");
	const fg = preset?.fg ?? "#ffffff";
	const label = preset?.label ?? (displayName ?? "?").trim().slice(0, 2).toUpperCase();

	return (
		<div
			style={{ ...sizeStyle, backgroundColor: bg, color: fg }}
			className="flex shrink-0 items-center justify-center rounded-lg border border-border/60 font-bold tracking-tight select-none"
		>
			<span className={size >= 44 ? "text-sm" : "text-xs"}>{label}</span>
		</div>
	);
}
