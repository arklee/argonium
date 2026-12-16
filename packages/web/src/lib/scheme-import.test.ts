import { describe, expect, it } from "vitest";
import { parseImportedScheme, sanitizeStoredCustomSchemes } from "./scheme-import";

const NORD_BASE16_JSON = JSON.stringify({
	scheme: "Nord Custom",
	base00: "2e3440",
	base01: "3b4252",
	base02: "434c5e",
	base03: "4c566a",
	base04: "d8dee9",
	base05: "e5e9f0",
	base06: "eceff4",
	base07: "8fbcbb",
	base08: "bf616a",
	base09: "d08770",
	base0A: "ebcb8b",
	base0B: "a3be8c",
	base0C: "88c0d0",
	base0D: "81a1c1",
	base0E: "b48ead",
	base0F: "5e81ac",
});

const TINTED_YAML = `
system: "base16"
name: "Everforest Light"
author: "Sainnhe"
variant: "light"
palette:
  base00: "#fdf6e3" # Background
  base01: "#f4f0d9"
  base02: "#efebd4"
  base03: "#939f91"
  base04: "#829181"
  base05: "#5c6a72"
  base06: "#4b565c"
  base07: "#3c474d"
  base08: "#f85552"
  base09: "#f57d26"
  base0A: "#dfa000"
  base0B: "#8da101"
  base0C: "#35a77c"
  base0D: "#3a94c5"
  base0E: "#df69ba"
  base0F: "#e66868"
`;

describe("parseImportedScheme", () => {
	it("imports classic flat Base16 JSON and auto-detects dark polarity", () => {
		const res = parseImportedScheme(NORD_BASE16_JSON);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.scheme.id).toBe("custom:nord-custom");
		expect(res.scheme.polarity).toBe("dark");
		expect(res.scheme.custom).toBe(true);
		// Tokens are derived from base00 / base05 / base0D: same hue, calmer surfaces, enforced contrast.
		expect(res.scheme.tokens?.background).toBe("#1e242f");
		expect(res.scheme.terminal?.red).toBe("#bf616a");
		expect(res.scheme.shikiTheme).toBe("github-dark");
	});

	it("imports Tinted Theming v0.11 YAML with palette block and comments", () => {
		const res = parseImportedScheme(TINTED_YAML);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.scheme.name).toBe("Everforest Light");
		expect(res.scheme.polarity).toBe("light");
		expect(res.scheme.tokens?.background).toBe("#faf6ea");
		expect(res.scheme.shikiTheme).toBe("github-light");
	});

	it("uses Base24 extra slots for bright ANSI colors", () => {
		const base24 = JSON.stringify({
			name: "Dracula 24",
			variant: "dark",
			palette: {
				...JSON.parse(NORD_BASE16_JSON),
				base10: "191a21",
				base12: "ff6e6e",
				base14: "69ff94",
			},
		});
		const res = parseImportedScheme(base24);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.scheme.terminal?.brightRed).toBe("#ff6e6e");
		expect(res.scheme.terminal?.brightGreen).toBe("#69ff94");
	});

	it("imports Argon full-token JSON and 3-color seed JSON", () => {
		const full = parseImportedScheme(
			JSON.stringify({
				name: "Oceanic",
				polarity: "dark",
				shikiTheme: "nord",
				tokens: {
					background: "oklch(0.22 0.03 240)",
					foreground: "#e2e8f0",
					primary: "#38bdf8",
					primaryForeground: "#0f172a",
				},
			}),
		);
		expect(full.ok).toBe(true);
		if (full.ok) {
			expect(full.scheme.shikiTheme).toBe("nord");
			expect(full.scheme.tokens?.card).toBe("oklch(0.22 0.03 240)");
		}

		const seed = parseImportedScheme(
			JSON.stringify({
				name: "Mint Cream",
				surface: "#f4fbf7",
				ink: "#163026",
				accent: "#0d9488",
			}),
		);
		expect(seed.ok).toBe(true);
		if (seed.ok) {
			expect(seed.scheme.polarity).toBe("light");
			// Primary is a deep, accent-tinted ink; the accent itself becomes the focus ring.
			expect(seed.scheme.tokens?.primary).toBe("#004e47");
			expect(seed.scheme.tokens?.ring).toBe("#0d9488");
		}
	});

	it("deduplicates generated ids and rejects unsafe CSS values", () => {
		const dup = parseImportedScheme(NORD_BASE16_JSON, ["custom:nord-custom"]);
		expect(dup.ok).toBe(true);
		if (dup.ok) expect(dup.scheme.id).toBe("custom:nord-custom-2");

		const unsafe = parseImportedScheme(
			JSON.stringify({
				name: "Bad",
				polarity: "dark",
				tokens: {
					background: "#111111; background-image: url(https://evil)",
					foreground: "#ffffff",
					primary: "#ffffff",
					primaryForeground: "#111111",
				},
			}),
		);
		expect(unsafe.ok).toBe(false);
	});

	it("falls back to default Shiki theme when imported shikiTheme is unknown", () => {
		const unknownTheme = parseImportedScheme(
			JSON.stringify({
				name: "Unknown Shiki",
				polarity: "dark",
				shikiTheme: "not-a-real-theme",
				tokens: {
					background: "#1e1e2e",
					foreground: "#cdd6f4",
					primary: "#cba6f7",
					primaryForeground: "#1e1e2e",
				},
			}),
		);
		expect(unknownTheme.ok).toBe(true);
		if (unknownTheme.ok) {
			expect(unknownTheme.scheme.shikiTheme).toBe("github-dark");
		}
	});
});

describe("sanitizeStoredCustomSchemes", () => {
	it("drops malformed entries and built-in id collisions", () => {
		const res = parseImportedScheme(NORD_BASE16_JSON);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		const valid = res.scheme;
		const cleaned = sanitizeStoredCustomSchemes([
			valid,
			{ ...valid, id: "nord" }, // built-in id collision
			{ id: "custom:bad", name: "Bad", polarity: "dark", tokens: { background: "var(--x)" } },
			null,
		]);
		expect(cleaned).toHaveLength(1);
		expect(cleaned[0]?.id).toBe("custom:nord-custom");
	});
});
