import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resumeAppearance, setResumeAppearance } from "./onboarding-resume";

beforeEach(() => {
	const values = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
		removeItem: (key: string) => values.delete(key),
	});
});
afterEach(() => vi.unstubAllGlobals());

it("only resumes appearance after an explicit title-bar change, until cleared", () => {
	expect(resumeAppearance()).toBe(false);
	setResumeAppearance(true);
	expect(resumeAppearance()).toBe(true);
	// The marker is not consumed by reads (including React StrictMode's repeated initializer).
	expect(resumeAppearance()).toBe(true);
	setResumeAppearance(false);
	expect(resumeAppearance()).toBe(false);
});

it("handles inaccessible device storage without crashing", () => {
	vi.stubGlobal("localStorage", {
		getItem: () => {
			throw new Error("denied");
		},
		setItem: () => {
			throw new Error("denied");
		},
		removeItem: () => {
			throw new Error("denied");
		},
	});
	expect(resumeAppearance()).toBe(false);
	expect(() => setResumeAppearance(true)).not.toThrow();
	expect(() => setResumeAppearance(false)).not.toThrow();
});
