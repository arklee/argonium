import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_SCHEMES, DEFAULT_DARK_SCHEME_ID, DEFAULT_LIGHT_SCHEME_ID } from "./color-schemes";
import { parseImportedScheme } from "./scheme-import";
import {
	addCustomScheme,
	getActiveDarkScheme,
	getActiveScheme,
	getSchemePreferences,
	getShikiThemes,
	initTheme,
	removeCustomScheme,
	setSchemePreference,
	setThemePreference,
} from "./theme";

const schemeById = (id: string) => BUILTIN_SCHEMES.find((s) => s.id === id)!;

function createFakeDom(initialDark = false) {
	const store = new Map<string, string>();
	const classes = new Set<string>();
	const props = new Map<string, string>();
	const dataset: Record<string, string> = {};
	const listeners = new Map<string, ((event: unknown) => void)[]>();

	const documentElement = {
		classList: {
			toggle(name: string, force?: boolean) {
				if (force === undefined) {
					if (classes.has(name)) classes.delete(name);
					else classes.add(name);
				} else if (force) classes.add(name);
				else classes.delete(name);
			},
			contains: (name: string) => classes.has(name),
		},
		style: {
			colorScheme: "",
			setProperty: (name: string, value: string) => props.set(name, value),
			removeProperty: (name: string) => props.delete(name),
		},
		dataset,
	};

	const localStorageMock = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, value);
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
	};

	const setTheme = vi.fn();
	const windowMock = {
		argonDesktop: { setTheme },
		matchMedia: () => ({
			matches: initialDark,
			addEventListener: (_type: string, fn: (event: unknown) => void) => {
				const list = listeners.get("media") ?? [];
				list.push(fn);
				listeners.set("media", list);
			},
		}),
		addEventListener: (type: string, fn: (event: unknown) => void) => {
			const list = listeners.get(type) ?? [];
			list.push(fn);
			listeners.set(type, list);
		},
	};

	vi.stubGlobal("localStorage", localStorageMock);
	vi.stubGlobal("document", { documentElement });
	vi.stubGlobal("window", windowMock);

	initTheme();

	return { store, classes, props, dataset, setTheme };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("theme and color schemes", () => {
	it("applies default light/dark without inline overrides and preserves argon.theme bridge", () => {
		const { classes, props, dataset, setTheme, store } = createFakeDom(false);
		expect(classes.has("dark")).toBe(false);
		expect(dataset.scheme).toBe(DEFAULT_LIGHT_SCHEME_ID);
		expect(props.size).toBe(0);
		expect(setTheme).toHaveBeenLastCalledWith("system");

		setThemePreference("dark");
		expect(classes.has("dark")).toBe(true);
		expect(dataset.scheme).toBe(DEFAULT_DARK_SCHEME_ID);
		expect(store.get("argon.theme")).toBe("dark");
		expect(setTheme).toHaveBeenLastCalledWith("dark");
	});

	it("stores independent light and dark schemes and updates CSS vars and Shiki tuple", () => {
		const { props, dataset } = createFakeDom(false);
		setThemePreference("dark");
		setSchemePreference("dark", "nord");
		expect(dataset.scheme).toBe("nord");
		expect(props.get("--background")).toBe(schemeById("nord").tokens?.background);

		// Selecting a light scheme keeps dark active when polarity is dark, while updating light preference and Shiki.
		setSchemePreference("light", "catppuccin-latte");
		expect(getSchemePreferences()).toEqual({ light: "catppuccin-latte", dark: "nord" });
		expect(getShikiThemes()).toEqual(["catppuccin-latte", "nord"]);
		expect(dataset.scheme).toBe("nord");

		// Switching polarity to light activates the saved light scheme.
		setThemePreference("light");
		expect(dataset.scheme).toBe("catppuccin-latte");
		expect(props.get("--background")).toBe(schemeById("catppuccin-latte").tokens?.background);

		// Reverting to default clears inline overrides.
		setSchemePreference("light", DEFAULT_LIGHT_SCHEME_ID);
		expect(dataset.scheme).toBe(DEFAULT_LIGHT_SCHEME_ID);
		expect(props.size).toBe(0);
	});

	it("persists custom schemes and falls back cleanly on removal", () => {
		const { dataset } = createFakeDom(false);
		setThemePreference("dark");
		const parsed = parseImportedScheme(
			JSON.stringify({
				name: "Custom Dark",
				polarity: "dark",
				surface: "#121318",
				ink: "#e4e6eb",
				accent: "#38bdf8",
			}),
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		const saved = addCustomScheme(parsed.scheme, true);
		expect(getActiveScheme().id).toBe(saved.id);
		expect(getActiveDarkScheme().id).toBe(saved.id);
		expect(dataset.scheme).toBe(saved.id);

		removeCustomScheme(saved.id);
		expect(getActiveScheme().id).toBe(DEFAULT_DARK_SCHEME_ID);
		expect(dataset.scheme).toBe(DEFAULT_DARK_SCHEME_ID);
	});
});
