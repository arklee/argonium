import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Activation, GuiError } from "../runtime/lifecycle";
import { createIcons, sanitizeSvg } from "./icons";

interface FakeAttr {
	name: string;
	value: string;
}

class FakeElement {
	readonly localName: string;
	readonly tagName: string;
	readonly attributes: FakeAttr[] = [];
	readonly children: FakeElement[] = [];
	textContent = "";

	constructor(tag: string, attrs: Record<string, string>) {
		this.localName = tag;
		this.tagName = tag;
		for (const [name, value] of Object.entries(attrs)) {
			this.attributes.push({ name, value });
		}
	}

	getAttribute(name: string): string | null {
		return this.attributes.find((a) => a.name === name)?.value ?? null;
	}

	querySelector(selector: string): FakeElement | null {
		if (this.tagName === selector) return this;
		for (const child of this.children) {
			const found = child.querySelector(selector);
			if (found) return found;
		}
		return null;
	}
}

class FakeDOMParser {
	parseFromString(xml: string, _mime: string) {
		const trimmed = xml.trim();
		const stack: FakeElement[] = [];
		let root: FakeElement | null = null;
		let malformed = false;
		const tokenRe = /<(\/?)([A-Za-z0-9:_-]+)([^>]*?)(\/?)>|([^<]+)/g;
		let match = tokenRe.exec(trimmed);
		let lastIndex = 0;

		while (match !== null) {
			if (match.index !== lastIndex) {
				malformed = true;
				break;
			}
			lastIndex = tokenRe.lastIndex;
			const [, closing, tag, attrStr, selfClosing, text] = match;
			if (text !== undefined) {
				if (stack.length > 0 && text.trim()) {
					stack[stack.length - 1]!.textContent += text;
				}
				match = tokenRe.exec(trimmed);
				continue;
			}
			if (closing) {
				const top = stack.pop();
				if (!top || top.tagName !== tag) {
					malformed = true;
					break;
				}
				match = tokenRe.exec(trimmed);
				continue;
			}
			const attrs: Record<string, string> = {};
			const attrRe = /([A-Za-z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
			let attrMatch = attrRe.exec(attrStr ?? "");
			while (attrMatch !== null) {
				attrs[attrMatch[1]!] = attrMatch[2] ?? attrMatch[3] ?? "";
				attrMatch = attrRe.exec(attrStr ?? "");
			}
			const el = new FakeElement(tag!, attrs);
			if (stack.length > 0) stack[stack.length - 1]!.children.push(el);
			else if (!root) root = el;
			else {
				malformed = true;
				break;
			}
			if (!selfClosing) stack.push(el);
			match = tokenRe.exec(trimmed);
		}
		if (lastIndex !== trimmed.length || stack.length > 0 || !root) malformed = true;
		const docRoot = malformed ? new FakeElement("parsererror", {}) : root!;
		return {
			documentElement: docRoot,
			querySelector: (selector: string) => docRoot.querySelector(selector),
		};
	}
}

beforeEach(() => {
	vi.stubGlobal("DOMParser", FakeDOMParser);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

it("sanitizes filled and stroked SVGs and prefixes local id and url(#id) references", () => {
	const filled = sanitizeSvg(
		'<svg viewBox="0 0 16 16" fill="currentColor" width="64" height="64"><defs><clipPath id="clip"><rect x="0" y="0" width="16" height="16"/></clipPath></defs><path d="M0 0h16v16H0z" clip-path="url(#clip)"/></svg>',
		"p1-",
	);
	expect(filled.viewBox).toBe("0 0 16 16");
	expect(filled.fill).toBe("currentColor");
	expect(filled.innerHtml).toContain('id="p1-clip"');
	expect(filled.innerHtml).toContain('clip-path="url(#p1-clip)"');

	const stroked = sanitizeSvg(
		'<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="9"/></svg>',
		"p2-",
	);
	expect(stroked.stroke).toBe("currentColor");
	expect(stroked.strokeWidth).toBe("1.5");
	expect(stroked.strokeLinecap).toBe("round");
});

it("accepts an SVG namespace without passing it through and paints unstyled shapes", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const icons = createIcons(instance);
	icons.api.register("circle", '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="5"/></svg>');
	icons.api.register("outline", '<svg fill="none" stroke="currentColor"><circle r="5"/></svg>');
	instance.commit();
	expect(renderToStaticMarkup(<icons.Icon name="circle" />)).toContain('fill="currentColor"');
	expect(renderToStaticMarkup(<icons.Icon name="outline" />)).toContain('fill="none"');
	instance.dispose();
});

it("supports registering an icon after resolve(), renders it via Icon, and falls back on dispose", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const icons = createIcons(instance);

	// Resolve before register during activation
	const Resolved = icons.resolve("custom-bolt");
	const disposeIcon = icons.api.register(
		"custom-bolt",
		'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
	);
	instance.commit();

	const resolvedHtml = renderToStaticMarkup(<Resolved className="size-5" />);
	expect(resolvedHtml).toContain("<svg");
	expect(resolvedHtml).toContain('fill="currentColor"');
	expect(resolvedHtml).toContain("M13 2L3 14h9l-1 8 10-12h-9l1-8z");

	const hostIconHtml = renderToStaticMarkup(<icons.Icon name="custom-bolt" />);
	expect(hostIconHtml).toContain("M13 2L3 14h9l-1 8 10-12h-9l1-8z");

	disposeIcon();
	const fallbackHtml = renderToStaticMarkup(<Resolved />);
	expect(fallbackHtml).not.toContain("M13 2L3 14h9l-1 8 10-12h-9l1-8z");
});

it("rejects forbidden elements, event handlers, external URLs, malformed XML, empty SVGs, and duplicate names", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const icons = createIcons(instance);

	const invalidSvgs = [
		'<svg viewBox="0 0 24 24"><script>alert(1)</script><path d="M0 0h10"/></svg>',
		'<svg viewBox="0 0 24 24"><foreignObject><div>hi</div></foreignObject><path d="M0 0h10"/></svg>',
		'<svg viewBox="0 0 24 24"><image href="https://evil.example/a.png"/><path d="M0 0h10"/></svg>',
		'<svg viewBox="0 0 24 24"><use href="#other"/><path d="M0 0h10"/></svg>',
		'<svg viewBox="0 0 24 24"><animate attributeName="x"/><path d="M0 0h10"/></svg>',
		'<svg viewBox="0 0 24 24" onclick="alert(1)"><path d="M0 0h10"/></svg>',
		'<svg viewBox="0 0 24 24"><path d="M0 0h10" onload="alert(1)"/></svg>',
		'<svg viewBox="0 0 24 24"><path d="M0 0h10" fill="url(https://evil.example/g)"/></svg>',
		'<svg viewBox="0 0 24 24"><path d="M0 0h10" fill="javascript:alert(1)"/></svg>',
		"<svg><path d='M0 0'",
		"<div>not svg</div>",
		'<svg viewBox="0 0 24 24"><title>No shapes</title></svg>',
	];

	for (const svg of invalidSvgs) {
		expect(() => icons.api.register("bad", svg)).toThrowError(GuiError);
	}

	icons.api.register("dup", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/></svg>');
	try {
		icons.api.register("dup", '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/></svg>');
		expect.unreachable("expected conflict");
	} catch (error) {
		expect((error as GuiError).code).toBe("conflict");
	}
});
