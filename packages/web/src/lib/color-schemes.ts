import type { ThemeInput } from "@streamdown/code";
import { deriveSchemeTokens, type SchemeSeed } from "./scheme-derive";

export type SchemePolarity = "light" | "dark";
export type ShikiThemeName = Extract<ThemeInput, string>;

export interface SchemeTokens {
	background: string;
	foreground: string;
	card: string;
	cardForeground: string;
	popover: string;
	popoverForeground: string;
	primary: string;
	primaryForeground: string;
	secondary: string;
	secondaryForeground: string;
	muted: string;
	mutedForeground: string;
	accent: string;
	accentForeground: string;
	destructive: string;
	border: string;
	input: string;
	ring: string;
	sidebar: string;
	sidebarForeground: string;
	sidebarPrimary: string;
	sidebarPrimaryForeground: string;
	sidebarAccent: string;
	sidebarAccentForeground: string;
	sidebarBorder: string;
	sidebarRing: string;
}

export interface SchemeTerminal {
	background: string;
	foreground: string;
	cursor: string;
	selectionBackground: string;
	black: string;
	red: string;
	green: string;
	yellow: string;
	blue: string;
	magenta: string;
	cyan: string;
	white: string;
	brightBlack: string;
	brightRed: string;
	brightGreen: string;
	brightYellow: string;
	brightBlue: string;
	brightMagenta: string;
	brightCyan: string;
	brightWhite: string;
}

export interface ColorScheme {
	id: string;
	name: string;
	polarity: SchemePolarity;
	shikiTheme: ShikiThemeName;
	/** [background, sidebar, primary/accent, foreground] used for preview swatches. */
	preview: [string, string, string, string];
	/** Undefined on the built-in default schemes so index.css `:root` / `.dark` remain the single source of truth. */
	tokens?: SchemeTokens;
	terminal?: SchemeTerminal;
	custom?: boolean;
}

export const DEFAULT_LIGHT_SCHEME_ID = "default-light";
export const DEFAULT_DARK_SCHEME_ID = "default-dark";

export const SCHEME_TOKEN_VARS: readonly [keyof SchemeTokens, string][] = [
	["background", "--background"],
	["foreground", "--foreground"],
	["card", "--card"],
	["cardForeground", "--card-foreground"],
	["popover", "--popover"],
	["popoverForeground", "--popover-foreground"],
	["primary", "--primary"],
	["primaryForeground", "--primary-foreground"],
	["secondary", "--secondary"],
	["secondaryForeground", "--secondary-foreground"],
	["muted", "--muted"],
	["mutedForeground", "--muted-foreground"],
	["accent", "--accent"],
	["accentForeground", "--accent-foreground"],
	["destructive", "--destructive"],
	["border", "--border"],
	["input", "--input"],
	["ring", "--ring"],
	["sidebar", "--sidebar"],
	["sidebarForeground", "--sidebar-foreground"],
	["sidebarPrimary", "--sidebar-primary"],
	["sidebarPrimaryForeground", "--sidebar-primary-foreground"],
	["sidebarAccent", "--sidebar-accent"],
	["sidebarAccentForeground", "--sidebar-accent-foreground"],
	["sidebarBorder", "--sidebar-border"],
	["sidebarRing", "--sidebar-ring"],
];

export function terminalAnsiPalette(terminal: SchemeTerminal): string[] {
	return [
		terminal.black,
		terminal.red,
		terminal.green,
		terminal.yellow,
		terminal.blue,
		terminal.magenta,
		terminal.cyan,
		terminal.white,
		terminal.brightBlack,
		terminal.brightRed,
		terminal.brightGreen,
		terminal.brightYellow,
		terminal.brightBlue,
		terminal.brightMagenta,
		terminal.brightCyan,
		terminal.brightWhite,
	];
}

export const SHIKI_BUNDLED_THEMES: ReadonlySet<ShikiThemeName> = new Set<ShikiThemeName>([
	"andromeeda",
	"aurora-x",
	"ayu-dark",
	"ayu-light",
	"ayu-mirage",
	"catppuccin-frappe",
	"catppuccin-latte",
	"catppuccin-macchiato",
	"catppuccin-mocha",
	"dark-plus",
	"dracula",
	"dracula-soft",
	"everforest-dark",
	"everforest-light",
	"github-dark",
	"github-dark-default",
	"github-dark-dimmed",
	"github-dark-high-contrast",
	"github-light",
	"github-light-default",
	"github-light-high-contrast",
	"gruvbox-dark-hard",
	"gruvbox-dark-medium",
	"gruvbox-dark-soft",
	"gruvbox-light-hard",
	"gruvbox-light-medium",
	"gruvbox-light-soft",
	"horizon",
	"horizon-bright",
	"houston",
	"kanagawa-dragon",
	"kanagawa-lotus",
	"kanagawa-wave",
	"laserwave",
	"light-plus",
	"material-theme",
	"material-theme-darker",
	"material-theme-lighter",
	"material-theme-ocean",
	"material-theme-palenight",
	"min-dark",
	"min-light",
	"monokai",
	"night-owl",
	"night-owl-light",
	"nord",
	"one-dark-pro",
	"one-light",
	"plastic",
	"poimandres",
	"red",
	"rose-pine",
	"rose-pine-dawn",
	"rose-pine-moon",
	"slack-dark",
	"slack-ochin",
	"snazzy-light",
	"solarized-dark",
	"solarized-light",
	"synthwave-84",
	"tokyo-night",
	"vesper",
	"vitesse-black",
	"vitesse-dark",
	"vitesse-light",
]);

export function isBundledShikiTheme(value: unknown): value is ShikiThemeName {
	return typeof value === "string" && SHIKI_BUNDLED_THEMES.has(value as ShikiThemeName);
}

const HEX_COLOR_RE = /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i;
const FUNC_COLOR_RE = /^(?:rgba?|hsla?|oklch|oklab|color-mix)\(([^;{}()]+|\([^;{}()]*\))+\)$/i;

/** Validates CSS color literals before writing them into inline styles or localStorage. */
export function isSafeCssColor(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > 128) return false;
	if (HEX_COLOR_RE.test(trimmed)) return true;
	if (!FUNC_COLOR_RE.test(trimmed)) return false;
	const lower = trimmed.toLowerCase();
	if (lower.includes("url(") || lower.includes("var(") || lower.includes("expression(")) return false;
	return /^[\w\s.,%#/+()-]+$/.test(trimmed);
}

/**
 * Built-in schemes. Themed ones give only seed colors; the UI tokens are derived from them
 * (scheme-derive.ts) so every scheme follows the same surface ladder and contrast rules.
 */
type BuiltinSchemeDef = Omit<ColorScheme, "tokens" | "preview" | "terminal"> & { terminal: SchemeTerminal } & (
		| { preview: ColorScheme["preview"]; seed?: undefined }
		| { seed: Omit<SchemeSeed, "polarity">; preview?: undefined }
	);

function buildScheme(def: BuiltinSchemeDef): ColorScheme {
	if (!def.seed) {
		const { seed: _seed, ...scheme } = def;
		return scheme;
	}
	const { seed, terminal, ...rest } = def;
	const tokens = deriveSchemeTokens({ polarity: def.polarity, ...seed });
	return {
		...rest,
		preview: [tokens.background, tokens.sidebar, tokens.ring, tokens.foreground],
		tokens,
		// The terminal sits on the page background; keep its own ANSI colors.
		terminal: { ...terminal, background: tokens.background },
	};
}

const BUILTIN_SCHEME_DEFS: readonly BuiltinSchemeDef[] = [
	// -------------------------------------------------------------------------
	// Light schemes
	// -------------------------------------------------------------------------
	{
		id: DEFAULT_LIGHT_SCHEME_ID,
		name: "Default",
		polarity: "light",
		shikiTheme: "github-light",
		preview: ["#ffffff", "#f7f7f5", "#18181b", "#18181b"],
		terminal: {
			background: "#ffffff",
			foreground: "#171717",
			cursor: "#171717",
			selectionBackground: "#00000030",
			black: "#171717",
			red: "#cd3131",
			green: "#008000",
			yellow: "#949800",
			blue: "#0451a5",
			magenta: "#bc05bc",
			cyan: "#0598bc",
			white: "#555555",
			brightBlack: "#666666",
			brightRed: "#cd3131",
			brightGreen: "#14ce14",
			brightYellow: "#b5ba00",
			brightBlue: "#0451a5",
			brightMagenta: "#bc05bc",
			brightCyan: "#0598bc",
			brightWhite: "#a5a5a5",
		},
	},
	{
		id: "warm-light",
		name: "Warm Paper",
		polarity: "light",
		shikiTheme: "vitesse-light",
		seed: { background: "#faf8f5", foreground: "#2b2623", accent: "#c45a3b", destructive: "#c93b3b" },
		terminal: {
			background: "#faf8f5",
			foreground: "#2b2623",
			cursor: "#c45a3b",
			selectionBackground: "#c45a3b2e",
			black: "#2b2623",
			red: "#b54032",
			green: "#4d7c3f",
			yellow: "#9a6b24",
			blue: "#396d8c",
			magenta: "#8c4a6e",
			cyan: "#2f7a78",
			white: "#8c8178",
			brightBlack: "#6d625a",
			brightRed: "#c94b3b",
			brightGreen: "#5c8f4c",
			brightYellow: "#ae7b2e",
			brightBlue: "#457fa1",
			brightMagenta: "#a0587f",
			brightCyan: "#388d8a",
			brightWhite: "#b5aaa0",
		},
	},
	{
		id: "graphite-light",
		name: "Cool Graphite",
		polarity: "light",
		shikiTheme: "github-light-default",
		seed: { background: "#f8fafc", foreground: "#1e293b", accent: "#2563eb", destructive: "#dc2626" },
		terminal: {
			background: "#f8fafc",
			foreground: "#1e293b",
			cursor: "#2563eb",
			selectionBackground: "#2563eb26",
			black: "#1e293b",
			red: "#cf222e",
			green: "#116329",
			yellow: "#9a6700",
			blue: "#0969da",
			magenta: "#8250df",
			cyan: "#1b7c83",
			white: "#6e7781",
			brightBlack: "#57606a",
			brightRed: "#a40e26",
			brightGreen: "#1a7f37",
			brightYellow: "#bf8700",
			brightBlue: "#218bff",
			brightMagenta: "#a475f9",
			brightCyan: "#3192aa",
			brightWhite: "#8c959f",
		},
	},
	{
		id: "catppuccin-latte",
		name: "Catppuccin Latte",
		polarity: "light",
		shikiTheme: "catppuccin-latte",
		seed: { background: "#eff1f5", foreground: "#4c4f69", accent: "#8839ef", destructive: "#d20f39" },
		terminal: {
			background: "#eff1f5",
			foreground: "#4c4f69",
			cursor: "#dc8a78",
			selectionBackground: "#acb0be55",
			black: "#5c5f77",
			red: "#d20f39",
			green: "#40a02b",
			yellow: "#df8e1d",
			blue: "#1e66f5",
			magenta: "#ea76cb",
			cyan: "#179299",
			white: "#acb0be",
			brightBlack: "#6c6f85",
			brightRed: "#d20f39",
			brightGreen: "#40a02b",
			brightYellow: "#df8e1d",
			brightBlue: "#1e66f5",
			brightMagenta: "#ea76cb",
			brightCyan: "#179299",
			brightWhite: "#bcc0cc",
		},
	},
	{
		id: "rose-pine-dawn",
		name: "Rosé Pine Dawn",
		polarity: "light",
		shikiTheme: "rose-pine-dawn",
		seed: { background: "#faf4ed", foreground: "#575279", accent: "#286983", destructive: "#b4637a" },
		terminal: {
			background: "#faf4ed",
			foreground: "#575279",
			cursor: "#575279",
			selectionBackground: "#dfdad980",
			black: "#575279",
			red: "#b4637a",
			green: "#286983",
			yellow: "#ea9d34",
			blue: "#56949f",
			magenta: "#907aa9",
			cyan: "#d7827e",
			white: "#9893a5",
			brightBlack: "#797593",
			brightRed: "#b4637a",
			brightGreen: "#286983",
			brightYellow: "#ea9d34",
			brightBlue: "#56949f",
			brightMagenta: "#907aa9",
			brightCyan: "#d7827e",
			brightWhite: "#cecacd",
		},
	},
	{
		id: "gruvbox-light",
		name: "Gruvbox Light",
		polarity: "light",
		shikiTheme: "gruvbox-light-medium",
		seed: { background: "#fbf1c7", foreground: "#3c3836", accent: "#af3a03", destructive: "#9d0006" },
		terminal: {
			background: "#fbf1c7",
			foreground: "#3c3836",
			cursor: "#3c3836",
			selectionBackground: "#d5c4a188",
			black: "#3c3836",
			red: "#cc241d",
			green: "#98971a",
			yellow: "#d79921",
			blue: "#458588",
			magenta: "#b16286",
			cyan: "#689d6a",
			white: "#7c6f64",
			brightBlack: "#928374",
			brightRed: "#9d0006",
			brightGreen: "#79740e",
			brightYellow: "#b57614",
			brightBlue: "#076678",
			brightMagenta: "#8f3f71",
			brightCyan: "#427b58",
			brightWhite: "#a89984",
		},
	},
	{
		id: "solarized-light",
		name: "Solarized Light",
		polarity: "light",
		shikiTheme: "solarized-light",
		seed: { background: "#fdf6e3", foreground: "#586e75", accent: "#268bd2", destructive: "#dc322f" },
		terminal: {
			background: "#fdf6e3",
			foreground: "#586e75",
			cursor: "#586e75",
			selectionBackground: "#eee8d5",
			black: "#073642",
			red: "#dc322f",
			green: "#859900",
			yellow: "#b58900",
			blue: "#268bd2",
			magenta: "#d33682",
			cyan: "#2aa198",
			white: "#93a1a1",
			brightBlack: "#657b83",
			brightRed: "#cb4b16",
			brightGreen: "#586e75",
			brightYellow: "#657b83",
			brightBlue: "#839496",
			brightMagenta: "#6c71c4",
			brightCyan: "#93a1a1",
			brightWhite: "#eee8d5",
		},
	},

	// -------------------------------------------------------------------------
	// Dark schemes
	// -------------------------------------------------------------------------
	{
		id: DEFAULT_DARK_SCHEME_ID,
		name: "Default",
		polarity: "dark",
		shikiTheme: "github-dark",
		preview: ["#141416", "#101012", "#ededf0", "#ececef"],
		terminal: {
			background: "#171717",
			foreground: "#ececec",
			cursor: "#ececec",
			selectionBackground: "#ffffff40",
			black: "#1e1e1e",
			red: "#f14c4c",
			green: "#23d18b",
			yellow: "#f5f543",
			blue: "#3b8eea",
			magenta: "#d670d6",
			cyan: "#29b8db",
			white: "#cccccc",
			brightBlack: "#666666",
			brightRed: "#f14c4c",
			brightGreen: "#23d18b",
			brightYellow: "#f5f543",
			brightBlue: "#3b8eea",
			brightMagenta: "#d670d6",
			brightCyan: "#29b8db",
			brightWhite: "#e5e5e5",
		},
	},
	{
		id: "warm-dark",
		name: "Warm Paper",
		polarity: "dark",
		shikiTheme: "vitesse-dark",
		seed: { background: "#1c1917", foreground: "#ede8e2", accent: "#d97757", destructive: "#ef4444" },
		terminal: {
			background: "#1c1917",
			foreground: "#ede8e2",
			cursor: "#d97757",
			selectionBackground: "#d9775738",
			black: "#292524",
			red: "#e06c60",
			green: "#8ab87a",
			yellow: "#d9a95b",
			blue: "#7aa2c4",
			magenta: "#c48ab0",
			cyan: "#6fb3ad",
			white: "#d6cfc7",
			brightBlack: "#78716c",
			brightRed: "#f08075",
			brightGreen: "#9ec98f",
			brightYellow: "#e6ba73",
			brightBlue: "#90b5d4",
			brightMagenta: "#d49ec2",
			brightCyan: "#85c4be",
			brightWhite: "#f5f0ea",
		},
	},
	{
		id: "graphite-dark",
		name: "Cool Graphite",
		polarity: "dark",
		shikiTheme: "github-dark-default",
		seed: { background: "#0f1115", foreground: "#e2e8f0", accent: "#60a5fa", destructive: "#f87171" },
		terminal: {
			background: "#0f1115",
			foreground: "#e2e8f0",
			cursor: "#60a5fa",
			selectionBackground: "#60a5fa33",
			black: "#1e222a",
			red: "#ff7b72",
			green: "#3fb950",
			yellow: "#d29922",
			blue: "#58a6ff",
			magenta: "#bc8cff",
			cyan: "#39c5cf",
			white: "#b1bac4",
			brightBlack: "#6e7681",
			brightRed: "#ffa198",
			brightGreen: "#56d364",
			brightYellow: "#e3b341",
			brightBlue: "#79c0ff",
			brightMagenta: "#d2a8ff",
			brightCyan: "#56d4dd",
			brightWhite: "#f0f6fc",
		},
	},
	{
		id: "nord",
		name: "Nord",
		polarity: "dark",
		shikiTheme: "nord",
		seed: { background: "#2e3440", foreground: "#eceff4", accent: "#88c0d0", destructive: "#bf616a" },
		terminal: {
			background: "#2e3440",
			foreground: "#d8dee9",
			cursor: "#d8dee9",
			selectionBackground: "#434c5ecc",
			black: "#3b4252",
			red: "#bf616a",
			green: "#a3be8c",
			yellow: "#ebcb8b",
			blue: "#81a1c1",
			magenta: "#b48ead",
			cyan: "#88c0d0",
			white: "#e5e9f0",
			brightBlack: "#4c566a",
			brightRed: "#bf616a",
			brightGreen: "#a3be8c",
			brightYellow: "#ebcb8b",
			brightBlue: "#81a1c1",
			brightMagenta: "#b48ead",
			brightCyan: "#8fbcbb",
			brightWhite: "#eceff4",
		},
	},
	{
		id: "catppuccin-mocha",
		name: "Catppuccin Mocha",
		polarity: "dark",
		shikiTheme: "catppuccin-mocha",
		seed: { background: "#1e1e2e", foreground: "#cdd6f4", accent: "#b4befe", destructive: "#f38ba8" },
		terminal: {
			background: "#1e1e2e",
			foreground: "#cdd6f4",
			cursor: "#f5e0dc",
			selectionBackground: "#585b7080",
			black: "#45475a",
			red: "#f38ba8",
			green: "#a6e3a1",
			yellow: "#f9e2af",
			blue: "#89b4fa",
			magenta: "#f5c2e7",
			cyan: "#94e2d5",
			white: "#bac2de",
			brightBlack: "#585b70",
			brightRed: "#f38ba8",
			brightGreen: "#a6e3a1",
			brightYellow: "#f9e2af",
			brightBlue: "#89b4fa",
			brightMagenta: "#f5c2e7",
			brightCyan: "#94e2d5",
			brightWhite: "#a6adc8",
		},
	},
	{
		id: "tokyo-night",
		name: "Tokyo Night",
		polarity: "dark",
		shikiTheme: "tokyo-night",
		seed: { background: "#1a1b26", foreground: "#c0caf5", accent: "#7dcfff", destructive: "#f7768e" },
		terminal: {
			background: "#1a1b26",
			foreground: "#c0caf5",
			cursor: "#c0caf5",
			selectionBackground: "#33467c",
			black: "#15161e",
			red: "#f7768e",
			green: "#9ece6a",
			yellow: "#e0af68",
			blue: "#7aa2f7",
			magenta: "#bb9af7",
			cyan: "#7dcfff",
			white: "#a9b1d6",
			brightBlack: "#414868",
			brightRed: "#f7768e",
			brightGreen: "#9ece6a",
			brightYellow: "#e0af68",
			brightBlue: "#7aa2f7",
			brightMagenta: "#bb9af7",
			brightCyan: "#7dcfff",
			brightWhite: "#c0caf5",
		},
	},
	{
		id: "dracula",
		name: "Dracula",
		polarity: "dark",
		shikiTheme: "dracula",
		seed: { background: "#282a36", foreground: "#f8f8f2", accent: "#bd93f9", destructive: "#ff5555" },
		terminal: {
			background: "#282a36",
			foreground: "#f8f8f2",
			cursor: "#f8f8f2",
			selectionBackground: "#44475a",
			black: "#21222c",
			red: "#ff5555",
			green: "#50fa7b",
			yellow: "#f1fa8c",
			blue: "#bd93f9",
			magenta: "#ff79c6",
			cyan: "#8be9fd",
			white: "#f8f8f2",
			brightBlack: "#6272a4",
			brightRed: "#ff6e6e",
			brightGreen: "#69ff94",
			brightYellow: "#ffffa5",
			brightBlue: "#d6acff",
			brightMagenta: "#ff92df",
			brightCyan: "#a4ffff",
			brightWhite: "#ffffff",
		},
	},
	{
		id: "gruvbox-dark",
		name: "Gruvbox Dark",
		polarity: "dark",
		shikiTheme: "gruvbox-dark-medium",
		seed: { background: "#282828", foreground: "#ebdbb2", accent: "#fabd2f", destructive: "#fb4934" },
		terminal: {
			background: "#282828",
			foreground: "#ebdbb2",
			cursor: "#ebdbb2",
			selectionBackground: "#50494599",
			black: "#282828",
			red: "#cc241d",
			green: "#98971a",
			yellow: "#d79921",
			blue: "#458588",
			magenta: "#b16286",
			cyan: "#689d6a",
			white: "#a89984",
			brightBlack: "#928374",
			brightRed: "#fb4934",
			brightGreen: "#b8bb26",
			brightYellow: "#fabd2f",
			brightBlue: "#83a598",
			brightMagenta: "#d3869b",
			brightCyan: "#8ec07c",
			brightWhite: "#ebdbb2",
		},
	},
	{
		id: "rose-pine",
		name: "Rosé Pine",
		polarity: "dark",
		shikiTheme: "rose-pine",
		seed: { background: "#191724", foreground: "#e0def4", accent: "#ebbcba", destructive: "#eb6f92" },
		terminal: {
			background: "#191724",
			foreground: "#e0def4",
			cursor: "#e0def4",
			selectionBackground: "#403d5299",
			black: "#26233a",
			red: "#eb6f92",
			green: "#31748f",
			yellow: "#f6c177",
			blue: "#9ccfd8",
			magenta: "#c4a7e7",
			cyan: "#ebbcba",
			white: "#e0def4",
			brightBlack: "#6e6a86",
			brightRed: "#eb6f92",
			brightGreen: "#31748f",
			brightYellow: "#f6c177",
			brightBlue: "#9ccfd8",
			brightMagenta: "#c4a7e7",
			brightCyan: "#ebbcba",
			brightWhite: "#e0def4",
		},
	},
	{
		id: "obsidian-warm",
		name: "Obsidian Warm",
		polarity: "dark",
		shikiTheme: "github-dark-dimmed",
		seed: { background: "#1c1917", foreground: "#f2ece6", accent: "#e08a5b", destructive: "#f87171" },
		terminal: {
			background: "#1c1917",
			foreground: "#ede6df",
			cursor: "#e08a5b",
			selectionBackground: "#443a3299",
			black: "#1c1917",
			red: "#e57368",
			green: "#8ab87a",
			yellow: "#e0a458",
			blue: "#79a6d2",
			magenta: "#c689b8",
			cyan: "#6eb5b0",
			white: "#d6cdc4",
			brightBlack: "#6e6259",
			brightRed: "#f0877d",
			brightGreen: "#9ec98e",
			brightYellow: "#ebb66c",
			brightBlue: "#8cb8e3",
			brightMagenta: "#d69cc9",
			brightCyan: "#82c7c2",
			brightWhite: "#f5f0eb",
		},
	},
	{
		id: "one-dark",
		name: "One Dark",
		polarity: "dark",
		shikiTheme: "one-dark-pro",
		seed: { background: "#282c34", foreground: "#d4d8e0", accent: "#61afef", destructive: "#e06c75" },
		terminal: {
			background: "#282c34",
			foreground: "#abb2bf",
			cursor: "#528bff",
			selectionBackground: "#3e4451",
			black: "#282c34",
			red: "#e06c75",
			green: "#98c379",
			yellow: "#e5c07b",
			blue: "#61afef",
			magenta: "#c678dd",
			cyan: "#56b6c2",
			white: "#abb2bf",
			brightBlack: "#5c6370",
			brightRed: "#e06c75",
			brightGreen: "#98c379",
			brightYellow: "#e5c07b",
			brightBlue: "#61afef",
			brightMagenta: "#c678dd",
			brightCyan: "#56b6c2",
			brightWhite: "#ffffff",
		},
	},
];

export const BUILTIN_SCHEMES: readonly ColorScheme[] = BUILTIN_SCHEME_DEFS.map(buildScheme);
