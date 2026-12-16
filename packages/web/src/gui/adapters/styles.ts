import type { Dispose, GuiStyles } from "@argonium/gui-sdk";
import { type Activation, GuiError } from "../runtime/lifecycle";

const MAX_CSS_BYTES = 256 * 1024;

/** Strip CSS comments and strings to validate brace balance and forbid @import. */
function validateCss(css: string): void {
	if (typeof css !== "string" || !css.trim()) throw new GuiError("invalid", "Stylesheet must be non-empty");
	if (new TextEncoder().encode(css).byteLength > MAX_CSS_BYTES)
		throw new GuiError("invalid", "Stylesheet exceeds 256 KiB limit");

	let depth = 0;
	let stripped = "";
	for (let i = 0; i < css.length; i++) {
		const ch = css[i];
		const next = css[i + 1];
		if (ch === "/" && next === "*") {
			const end = css.indexOf("*/", i + 2);
			if (end < 0) throw new GuiError("invalid", "Unterminated CSS comment");
			i = end + 1;
			stripped += " ";
			continue;
		}
		if (ch === '"' || ch === "'") {
			const quote = ch;
			let closed = false;
			for (i++; i < css.length; i++) {
				if (css[i] === "\\") {
					i++;
					continue;
				}
				if (css[i] === quote) {
					closed = true;
					break;
				}
			}
			if (!closed) throw new GuiError("invalid", "Unterminated CSS string");
			stripped += " ";
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth < 0) throw new GuiError("invalid", "Unbalanced CSS braces");
		}
		stripped += ch;
	}
	if (depth !== 0) throw new GuiError("invalid", "Unbalanced CSS braces");
	if (/@import\b/i.test(stripped)) throw new GuiError("invalid", "@import is not allowed in extension stylesheets");
}

export function createStyles(instance: Activation): GuiStyles {
	return Object.freeze({
		add(css: string): Dispose {
			if (instance.signal.aborted || instance.ready) throw new GuiError("stale");
			validateCss(css);
			let disposed = false;
			let element: HTMLStyleElement | undefined;
			const remove = () => {
				if (disposed) return;
				disposed = true;
				element?.remove();
				element = undefined;
			};
			instance.beforeCommit(() => {
				if (disposed || instance.signal.aborted || typeof document === "undefined") return;
				element = document.createElement("style");
				element.dataset.argonGuiStyle = instance.id;
				element.textContent = `@layer argon-extensions {\n${css}\n}`;
				document.head.appendChild(element);
			});
			return instance.onDispose(remove);
		},
	});
}
