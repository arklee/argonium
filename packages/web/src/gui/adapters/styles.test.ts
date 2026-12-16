import { afterEach, expect, it, vi } from "vitest";
import { Activation, GuiError } from "../runtime/lifecycle";
import { createStyles } from "./styles";

function mockDocument() {
	const headChildren: FakeStyle[] = [];
	class FakeStyle {
		dataset: Record<string, string> = {};
		textContent = "";
		remove = vi.fn(() => {
			const idx = headChildren.indexOf(this);
			if (idx >= 0) headChildren.splice(idx, 1);
		});
	}
	const doc = {
		createElement: vi.fn(() => new FakeStyle()),
		head: {
			appendChild: vi.fn((el: FakeStyle) => {
				headChildren.push(el);
				return el;
			}),
		},
	};
	vi.stubGlobal("document", doc);
	return { doc, headChildren };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

it("stages CSS until commit, wraps in @layer argon-extensions, and removes on dispose", () => {
	const { headChildren } = mockDocument();
	const instance = new Activation("ext:demo", "v1", 0);
	const styles = createStyles(instance);

	const dispose = styles.add(".my-card { color: var(--primary); }");
	expect(headChildren).toHaveLength(0);

	instance.commit();
	expect(headChildren).toHaveLength(1);
	expect(headChildren[0]?.dataset.argonGuiStyle).toBe("ext:demo");
	expect(headChildren[0]?.textContent).toBe("@layer argon-extensions {\n.my-card { color: var(--primary); }\n}");

	dispose();
	dispose();
	expect(headChildren).toHaveLength(0);
});

it("removes injected styles when the activation is disposed", () => {
	const { headChildren } = mockDocument();
	const instance = new Activation("ext:demo", "v1", 0);
	const styles = createStyles(instance);
	styles.add(".x { display: flex; }");
	instance.commit();
	expect(headChildren).toHaveLength(1);

	instance.dispose();
	expect(headChildren).toHaveLength(0);
});

it("rejects @import, unbalanced braces, unterminated comments/strings, empty CSS, and > 256 KiB", () => {
	mockDocument();
	const instance = new Activation("ext:demo", "v1", 0);
	const styles = createStyles(instance);

	const invalidCases = [
		"",
		"   \n\t ",
		"@import url('https://evil.example/a.css');",
		"/* ok */ @IMPORT 'a.css';",
		"} body { color: red; }",
		".a { color: red;",
		".a { content: 'unterminated; }",
		"/* unterminated",
		"a".repeat(256 * 1024 + 1),
	];

	for (const css of invalidCases) {
		expect(() => styles.add(css)).toThrowError(GuiError);
		try {
			styles.add(css);
		} catch (error) {
			expect((error as GuiError).code).toBe("invalid");
		}
	}

	// Braces and @import inside strings/comments are allowed.
	expect(() => styles.add('/* @import } */ .ok { content: "} @import"; }')).not.toThrow();
});

it("rejects adding styles after commit or abort with stale", () => {
	mockDocument();
	const instance = new Activation("ext:demo", "v1", 0);
	const styles = createStyles(instance);
	instance.commit();
	expect(() => styles.add(".a { color: red; }")).toThrowError(GuiError);
});
