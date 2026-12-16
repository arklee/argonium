import type { ArgonDesktopBridge } from "@argonium/shared";
import { useSyncExternalStore } from "react";
import {
	BUILTIN_SCHEMES,
	type ColorScheme,
	DEFAULT_DARK_SCHEME_ID,
	DEFAULT_LIGHT_SCHEME_ID,
	SCHEME_TOKEN_VARS,
	type SchemePolarity,
	type ShikiThemeName,
} from "./color-schemes";
import { sanitizeStoredCustomSchemes } from "./scheme-import";

/**
 * Light / dark / follow-the-OS polarity plus independent light and dark color schemes.
 * Per-browser preferences (decisions D12): saved in localStorage and applied to <html>.
 */
export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface SchemePreferences {
	light: string;
	dark: string;
}

declare global {
	interface Window {
		/** Present only in the desktop shell: presentation hints and environment switching, nothing else. */
		argonDesktop?: ArgonDesktopBridge;
	}
}

const THEME_STORAGE_KEY = "argon.theme";
const SCHEMES_STORAGE_KEY = "argon.schemes";
const CUSTOM_SCHEMES_STORAGE_KEY = "argon.customSchemes";

const listeners = new Set<() => void>();
const boundWindows = new WeakSet<object>();
const mediaByWindow = new WeakMap<object, MediaQueryList>();

function getMedia(): MediaQueryList | undefined {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
	let media = mediaByWindow.get(window);
	if (!media) {
		media = window.matchMedia("(prefers-color-scheme: dark)");
		mediaByWindow.set(window, media);
	}
	return media;
}

function isThemePreference(value: unknown): value is ThemePreference {
	return value === "system" || value === "light" || value === "dark";
}

function readStorage(key: string): string | null {
	try {
		return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
	} catch {
		return null;
	}
}

function writeStorage(key: string, value: string | null): void {
	try {
		if (typeof localStorage === "undefined") return;
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		// Storage can be unavailable in the browser.
	}
}

export function getThemePreference(): ThemePreference {
	const stored = readStorage(THEME_STORAGE_KEY);
	return isThemePreference(stored) ? stored : "system";
}

function readCustomSchemes(): ColorScheme[] {
	const raw = readStorage(CUSTOM_SCHEMES_STORAGE_KEY);
	if (!raw) return [];
	try {
		return sanitizeStoredCustomSchemes(JSON.parse(raw));
	} catch {
		return [];
	}
}

function readSchemePreferences(): SchemePreferences {
	const fallback: SchemePreferences = { light: DEFAULT_LIGHT_SCHEME_ID, dark: DEFAULT_DARK_SCHEME_ID };
	const raw = readStorage(SCHEMES_STORAGE_KEY);
	if (!raw) return fallback;
	try {
		const parsed = JSON.parse(raw) as Partial<Record<SchemePolarity, unknown>>;
		return {
			light: typeof parsed?.light === "string" && parsed.light ? parsed.light : fallback.light,
			dark: typeof parsed?.dark === "string" && parsed.dark ? parsed.dark : fallback.dark,
		};
	} catch {
		return fallback;
	}
}

let preference: ThemePreference = getThemePreference();
let customSchemes: ColorScheme[] = readCustomSchemes();
let rawSchemePreferences: SchemePreferences = readSchemePreferences();

let allSchemesCache: ColorScheme[] = [...BUILTIN_SCHEMES, ...customSchemes];
let resolvedPrefsCache: SchemePreferences = { light: DEFAULT_LIGHT_SCHEME_ID, dark: DEFAULT_DARK_SCHEME_ID };
let activeLightSchemeCache: ColorScheme = BUILTIN_SCHEMES[0]!;
let activeDarkSchemeCache: ColorScheme = BUILTIN_SCHEMES.find((s) => s.id === DEFAULT_DARK_SCHEME_ID)!;
let activeSchemeCache: ColorScheme = activeLightSchemeCache;
let shikiThemesCache: [ShikiThemeName, ShikiThemeName] = [
	activeLightSchemeCache.shikiTheme,
	activeDarkSchemeCache.shikiTheme,
];

function findScheme(schemes: readonly ColorScheme[], id: string, polarity: SchemePolarity): ColorScheme {
	const fallbackId = polarity === "dark" ? DEFAULT_DARK_SCHEME_ID : DEFAULT_LIGHT_SCHEME_ID;
	return (
		schemes.find((s) => s.id === id && s.polarity === polarity) ??
		schemes.find((s) => s.id === fallbackId && s.polarity === polarity) ??
		BUILTIN_SCHEMES.find((s) => s.polarity === polarity)!
	);
}

function syncSnapshots(rebuildList = false): void {
	if (rebuildList) {
		allSchemesCache = [...BUILTIN_SCHEMES, ...customSchemes];
	}
	const lightScheme = findScheme(allSchemesCache, rawSchemePreferences.light, "light");
	const darkScheme = findScheme(allSchemesCache, rawSchemePreferences.dark, "dark");
	activeLightSchemeCache = lightScheme;
	activeDarkSchemeCache = darkScheme;

	if (resolvedPrefsCache.light !== lightScheme.id || resolvedPrefsCache.dark !== darkScheme.id) {
		resolvedPrefsCache = { light: lightScheme.id, dark: darkScheme.id };
	}
	if (shikiThemesCache[0] !== lightScheme.shikiTheme || shikiThemesCache[1] !== darkScheme.shikiTheme) {
		shikiThemesCache = [lightScheme.shikiTheme, darkScheme.shikiTheme];
	}
	activeSchemeCache = getResolvedTheme() === "dark" ? darkScheme : lightScheme;
}

export function getResolvedTheme(): ResolvedTheme {
	if (preference !== "system") return preference;
	return getMedia()?.matches ? "dark" : "light";
}

export function getSchemePreferences(): SchemePreferences {
	return resolvedPrefsCache;
}

export function getAllSchemes(): readonly ColorScheme[] {
	return allSchemesCache;
}

export function getActiveScheme(): ColorScheme {
	return activeSchemeCache;
}

export function getActiveDarkScheme(): ColorScheme {
	return activeDarkSchemeCache;
}

export function getShikiThemes(): [ShikiThemeName, ShikiThemeName] {
	return shikiThemesCache;
}

function apply(): void {
	syncSnapshots(false);
	const theme = getResolvedTheme();
	const scheme = activeSchemeCache;
	if (typeof window !== "undefined") {
		// Native chrome (Windows title bar buttons, macOS menus) follows the polarity preference too.
		window.argonDesktop?.setTheme(preference);
	}
	if (typeof document !== "undefined") {
		const root = document.documentElement;
		root.classList.toggle("dark", theme === "dark");
		// Native controls and scrollbars follow the chosen theme, not just the OS.
		root.style.colorScheme = theme;
		root.dataset.scheme = scheme.id;
		for (const [key, cssVar] of SCHEME_TOKEN_VARS) {
			if (scheme.tokens) root.style.setProperty(cssVar, scheme.tokens[key]);
			else root.style.removeProperty(cssVar);
		}
	}
	for (const listener of listeners) listener();
}

// Initialize caches eagerly so callers reading before initTheme() see resolved defaults.
syncSnapshots(true);

/** Call once before the first render so the page never flashes the wrong theme or color scheme. */
export function initTheme(): void {
	preference = getThemePreference();
	customSchemes = readCustomSchemes();
	rawSchemePreferences = readSchemePreferences();
	syncSnapshots(true);
	apply();

	if (typeof window === "undefined" || boundWindows.has(window)) return;
	boundWindows.add(window);

	getMedia()?.addEventListener("change", () => {
		if (preference === "system") apply();
	});

	// Keep other tabs of the same origin in sync.
	window.addEventListener("storage", (event) => {
		if (
			event.key !== null &&
			event.key !== THEME_STORAGE_KEY &&
			event.key !== SCHEMES_STORAGE_KEY &&
			event.key !== CUSTOM_SCHEMES_STORAGE_KEY
		) {
			return;
		}
		preference = getThemePreference();
		customSchemes = readCustomSchemes();
		rawSchemePreferences = readSchemePreferences();
		syncSnapshots(true);
		apply();
	});
}

export function setThemePreference(next: ThemePreference): void {
	preference = next;
	writeStorage(THEME_STORAGE_KEY, next === "system" ? null : next);
	apply();
}

function persistSchemePreferences(next: SchemePreferences): void {
	rawSchemePreferences = next;
	const isDefault = next.light === DEFAULT_LIGHT_SCHEME_ID && next.dark === DEFAULT_DARK_SCHEME_ID;
	writeStorage(SCHEMES_STORAGE_KEY, isDefault ? null : JSON.stringify(next));
}

export function setSchemePreference(polarity: SchemePolarity, id: string): void {
	const scheme = findScheme(allSchemesCache, id, polarity);
	persistSchemePreferences({ ...resolvedPrefsCache, [polarity]: scheme.id });
	apply();
}

function persistCustomSchemes(next: ColorScheme[]): void {
	customSchemes = next;
	writeStorage(CUSTOM_SCHEMES_STORAGE_KEY, next.length === 0 ? null : JSON.stringify(next));
	syncSnapshots(true);
}

export function addCustomScheme(scheme: ColorScheme, select = true): ColorScheme {
	const saved: ColorScheme = { ...scheme, custom: true };
	const existingIndex = customSchemes.findIndex((s) => s.id === saved.id);
	const nextCustom =
		existingIndex >= 0 ? customSchemes.map((s, i) => (i === existingIndex ? saved : s)) : [...customSchemes, saved];
	persistCustomSchemes(nextCustom);
	if (select) {
		persistSchemePreferences({ ...resolvedPrefsCache, [saved.polarity]: saved.id });
	}
	apply();
	return saved;
}

export function removeCustomScheme(id: string): void {
	const target = customSchemes.find((s) => s.id === id);
	if (!target) return;
	const nextCustom = customSchemes.filter((s) => s.id !== id);
	persistCustomSchemes(nextCustom);
	if (resolvedPrefsCache[target.polarity] === id) {
		const fallback = target.polarity === "dark" ? DEFAULT_DARK_SCHEME_ID : DEFAULT_LIGHT_SCHEME_ID;
		persistSchemePreferences({ ...resolvedPrefsCache, [target.polarity]: fallback });
	}
	apply();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useThemePreference(): ThemePreference {
	return useSyncExternalStore(subscribe, () => preference);
}

export function useResolvedTheme(): ResolvedTheme {
	return useSyncExternalStore(subscribe, getResolvedTheme);
}

export function useSchemePreferences(): SchemePreferences {
	return useSyncExternalStore(subscribe, getSchemePreferences);
}

export function useAllSchemes(): readonly ColorScheme[] {
	return useSyncExternalStore(subscribe, getAllSchemes);
}

export function useActiveScheme(): ColorScheme {
	return useSyncExternalStore(subscribe, getActiveScheme);
}

export function useActiveDarkScheme(): ColorScheme {
	return useSyncExternalStore(subscribe, getActiveDarkScheme);
}

export function useShikiThemes(): [ShikiThemeName, ShikiThemeName] {
	return useSyncExternalStore(subscribe, getShikiThemes, getShikiThemes);
}
