/**
 * The document an extension's client code runs in (decisions D28 S5): a sandboxed iframe (`allow-scripts` only,
 * opaque origin) whose CSP forbids all network access. The bootstrap defines `window.argon`, the only way out:
 * it talks to the host page over postMessage, and the host only forwards calls to the extension's own namespace.
 */

/** Theme variables copied into the frame so extension UI matches the app. */
const THEME_VARS = [
	"--background",
	"--foreground",
	"--card",
	"--card-foreground",
	"--primary",
	"--primary-foreground",
	"--secondary",
	"--secondary-foreground",
	"--muted",
	"--muted-foreground",
	"--accent",
	"--accent-foreground",
	"--destructive",
	"--border",
	"--input",
	"--ring",
	"--radius",
	"--ui-font",
	"--code-font",
	"--ui-font-size",
];

export interface FrameTheme {
	dark: boolean;
	vars: Record<string, string>;
}

export function readTheme(): FrameTheme {
	const root = document.documentElement;
	const style = getComputedStyle(root);
	const vars: Record<string, string> = {};
	for (const name of THEME_VARS) {
		const value = style.getPropertyValue(name).trim();
		if (value) vars[name] = value;
	}
	return { dark: root.classList.contains("dark"), vars };
}

/** What the frame is told about where it is shown. */
export interface FrameContext {
	namespace: string;
	slot: string;
	id: string;
	cwd?: string;
	language: string;
}

export interface FrameInit {
	context: FrameContext;
	theme: FrameTheme;
	state: unknown;
}

/** Inline JSON inside a <script> must not close the element. */
function scriptJson(value: unknown): string {
	// U+2028 / U+2029 are valid in JSON but end a line inside a script.
	const ls = String.fromCharCode(0x2028);
	const ps = String.fromCharCode(0x2029);
	return JSON.stringify(value ?? null)
		.replace(/</g, "\\u003c")
		.split(ls)
		.join("\\u2028")
		.split(ps)
		.join("\\u2029");
}

const BASE_STYLE = `
:root { color-scheme: light; }
:root.dark { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; color: var(--foreground);
  font-family: var(--ui-font, system-ui, sans-serif); font-size: var(--ui-font-size, 14px); line-height: 1.5; }
body { padding: 12px; }
/* The settings dialog already pads its pages. */
:root[data-slot="settings.section"] body { padding: 0; }
code, pre { font-family: var(--code-font, ui-monospace, monospace); }
a { color: inherit; }
.muted { color: var(--muted-foreground); }
.card { border: 1px solid var(--border); border-radius: var(--radius); padding: 12px; background: var(--card); color: var(--card-foreground); }
button { font: inherit; height: 32px; padding: 0 12px; border-radius: calc(var(--radius) * 0.8); cursor: pointer;
  border: 1px solid var(--border); background: var(--background); color: var(--foreground); }
button:hover { background: var(--muted); }
button.primary { background: var(--primary); color: var(--primary-foreground); border-color: transparent; }
button.primary:hover { opacity: .9; }
button:disabled { opacity: .5; cursor: default; }
input, select, textarea { font: inherit; border: 1px solid var(--input); border-radius: calc(var(--radius) * 0.8);
  background: transparent; color: inherit; padding: 4px 8px; }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
`;

/** Runs before the extension's code. Kept dependency-free: it is inlined as source. */
function bootstrap(init: FrameInit): void {
	const host = window.parent;
	const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
	const stateListeners = new Set<(s: unknown) => void>();
	const eventListeners = new Set<{ name?: string; cb(data: unknown, name: string): void }>();
	const themeListeners = new Set<(t: FrameTheme) => void>();
	let state = init.state;
	let nextId = 1;
	const applyTheme = (theme: FrameTheme) => {
		const root = document.documentElement;
		root.classList.toggle("dark", theme.dark);
		for (const [k, v] of Object.entries(theme.vars)) root.style.setProperty(k, v);
	};
	applyTheme(init.theme);
	document.documentElement.dataset.slot = init.context.slot;
	const post = (message: Record<string, unknown>) => host.postMessage({ argon: 1, ...message }, "*");
	window.addEventListener("message", (e) => {
		if (e.source !== host) return;
		const m = e.data as { argon?: number; type?: string; [k: string]: unknown };
		if (m?.argon !== 1) return;
		if (m.type === "result") {
			const p = pending.get(m.id as number);
			if (!p) return;
			pending.delete(m.id as number);
			if (m.ok) p.resolve(m.value);
			else p.reject(new Error(String(m.error)));
		} else if (m.type === "state") {
			state = m.state;
			for (const cb of stateListeners) cb(state);
		} else if (m.type === "event") {
			for (const l of eventListeners) if (!l.name || l.name === m.name) l.cb(m.data, m.name as string);
		} else if (m.type === "theme") {
			applyTheme(m.theme as FrameTheme);
			for (const cb of themeListeners) cb(m.theme as FrameTheme);
		}
	});
	const off = <T>(set: Set<T>, item: T) => {
		set.add(item);
		return () => void set.delete(item);
	};
	(window as unknown as { argon: unknown }).argon = Object.freeze({
		version: 1,
		context: Object.freeze(init.context),
		call(method: string, params?: unknown) {
			const id = nextId++;
			return new Promise((resolve, reject) => {
				pending.set(id, { resolve, reject });
				post({ type: "call", id, method, params });
			});
		},
		getState: () => state,
		onState: (cb: (s: unknown) => void) => off(stateListeners, cb),
		onEvent: (name: string | undefined, cb: (data: unknown, name: string) => void) => off(eventListeners, { name, cb }),
		onTheme: (cb: (t: FrameTheme) => void) => off(themeListeners, cb),
	});
	// Report content height so slots that size to content (settings) can grow.
	// documentElement never reports less than the frame's own height, so measure the body.
	const report = () => post({ type: "height", height: Math.ceil(document.body.getBoundingClientRect().height) });
	window.addEventListener("DOMContentLoaded", () => new ResizeObserver(report).observe(document.body));
	window.addEventListener("error", (e) => post({ type: "error", message: String(e.message) }));
	window.addEventListener("unhandledrejection", (e) => post({ type: "error", message: String(e.reason) }));
}

const CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

export function frameDocument(code: string, init: FrameInit): string {
	// `</script` inside the code would end the element early.
	const safeCode = code.replace(/<\/script/gi, "<\\/script");
	return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>${BASE_STYLE}</style>
<script>(${bootstrap.toString()})(${scriptJson(init)});</script>
</head><body><script>${safeCode}
</script></body></html>`;
}
