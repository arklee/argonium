import type { BuiltinIconName, Dispose, GuiIconProps, GuiIcons, IconName } from "@argonium/gui-sdk";
import {
	AlertCircle,
	AlertTriangle,
	Bot,
	Check,
	Clock,
	Code,
	Compass,
	File,
	Folder,
	GitBranch,
	Globe,
	Info,
	Layers,
	ListTodo,
	MessageSquare,
	Pause,
	Pencil,
	Play,
	Plus,
	Puzzle,
	Search,
	Settings,
	Sparkles,
	Square,
	Target,
	Terminal,
	Wrench,
	X,
} from "lucide-react";
import { type ComponentType, useSyncExternalStore } from "react";
import { create } from "zustand";
import { cn } from "@/lib/utils";
import type { SlotIcon } from "@/slots/registry";
import { type Activation, GuiError } from "../runtime/lifecycle";

const MAX_SVG_BYTES = 32 * 1024;
const VALID_ICON_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export const BUILTIN_ICONS: Record<BuiltinIconName, SlotIcon> = {
	puzzle: Puzzle,
	target: Target,
	compass: Compass,
	bot: Bot,
	file: File,
	folder: Folder,
	"git-branch": GitBranch,
	terminal: Terminal,
	sparkles: Sparkles,
	wrench: Wrench,
	settings: Settings,
	search: Search,
	check: Check,
	x: X,
	plus: Plus,
	pencil: Pencil,
	play: Play,
	pause: Pause,
	square: Square,
	info: Info,
	"alert-triangle": AlertTriangle,
	"alert-circle": AlertCircle,
	clock: Clock,
	"list-todo": ListTodo,
	layers: Layers,
	code: Code,
	globe: Globe,
	"message-square": MessageSquare,
};

const ALLOWED_ELEMENTS = new Set([
	"svg",
	"g",
	"path",
	"circle",
	"ellipse",
	"rect",
	"line",
	"polyline",
	"polygon",
	"defs",
	"clipPath",
	"mask",
	"linearGradient",
	"radialGradient",
	"stop",
	"title",
]);

const DRAWABLE_ELEMENTS = new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);

const FORBIDDEN_ELEMENTS = new Set([
	"script",
	"foreignObject",
	"image",
	"use",
	"style",
	"a",
	"animate",
	"animateMotion",
	"animateTransform",
	"set",
]);

const ALLOWED_ATTRS = new Set([
	"id",
	"viewBox",
	"fill",
	"fill-opacity",
	"fill-rule",
	"clip-rule",
	"clip-path",
	"mask",
	"stroke",
	"stroke-width",
	"stroke-linecap",
	"stroke-linejoin",
	"stroke-miterlimit",
	"stroke-dasharray",
	"stroke-dashoffset",
	"stroke-opacity",
	"opacity",
	"transform",
	"d",
	"cx",
	"cy",
	"r",
	"rx",
	"ry",
	"x",
	"y",
	"x1",
	"y1",
	"x2",
	"y2",
	"width",
	"height",
	"points",
	"offset",
	"stop-color",
	"stop-opacity",
	"gradientUnits",
	"gradientTransform",
	"fx",
	"fy",
	"cx",
	"cy",
	"spreadMethod",
	"clipPathUnits",
	"maskUnits",
	"maskContentUnits",
]);

const UNSAFE_VALUE_RE = /(?:javascript:|data:|https?:|\/\/)/i;
const URL_FUNC_RE = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;

export interface SanitizedSvg {
	viewBox: string;
	fill?: string;
	stroke?: string;
	strokeWidth?: string;
	strokeLinecap?: "butt" | "round" | "square" | "inherit";
	strokeLinejoin?: "miter" | "round" | "bevel" | "inherit";
	innerHtml: string;
}

function sanitizeValue(attrName: string, value: string, idPrefix: string): string {
	if (UNSAFE_VALUE_RE.test(value)) {
		throw new GuiError("invalid", `Unsafe SVG attribute value in ${attrName}`);
	}
	if (/url\(/i.test(value)) {
		let valid = true;
		const rewritten = value.replace(URL_FUNC_RE, (_match, _quote, ref: string) => {
			if (!ref.startsWith("#") || ref.length < 2) {
				valid = false;
				return "";
			}
			return `url(#${idPrefix}${ref.slice(1)})`;
		});
		if (!valid) throw new GuiError("invalid", `Disallowed url() reference in ${attrName}`);
		return rewritten;
	}
	if (attrName === "id") return `${idPrefix}${value}`;
	return value;
}

function serializeSanitizedNode(node: Element, idPrefix: string, stats: { drawables: number }): string | null {
	const tag = node.localName || node.tagName;
	if (FORBIDDEN_ELEMENTS.has(tag)) {
		throw new GuiError("invalid", `Forbidden SVG element: <${tag}>`);
	}
	if (!ALLOWED_ELEMENTS.has(tag)) {
		return null;
	}
	if (DRAWABLE_ELEMENTS.has(tag)) stats.drawables++;

	const attrs: string[] = [];
	for (const attr of Array.from(node.attributes)) {
		const name = attr.name;
		if (name.toLowerCase().startsWith("on")) {
			throw new GuiError("invalid", `Event handler attribute not allowed: ${name}`);
		}
		if (name === "href" || name === "xlink:href") {
			throw new GuiError("invalid", `External reference attribute not allowed: ${name}`);
		}
		if (!ALLOWED_ATTRS.has(name)) continue;
		const cleaned = sanitizeValue(name, attr.value, idPrefix);
		attrs.push(`${name}="${escapeAttr(cleaned)}"`);
	}

	const children: string[] = [];
	for (const child of Array.from(node.children)) {
		const serialized = serializeSanitizedNode(child, idPrefix, stats);
		if (serialized !== null) children.push(serialized);
	}
	if (tag === "title" && node.textContent) {
		children.push(escapeText(node.textContent));
	}

	const attrText = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
	return `<${tag}${attrText}>${children.join("")}</${tag}>`;
}

function escapeAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeText(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function sanitizeSvg(svg: string, idPrefix: string): SanitizedSvg {
	if (typeof svg !== "string" || !svg.trim()) throw new GuiError("invalid", "SVG must be a non-empty string");
	if (new TextEncoder().encode(svg).byteLength > MAX_SVG_BYTES)
		throw new GuiError("invalid", "SVG exceeds 32 KiB limit");

	const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
	if (doc.querySelector("parsererror")) {
		throw new GuiError("invalid", "Malformed SVG document");
	}
	const root = doc.documentElement;
	if (!root || (root.localName || root.tagName).toLowerCase() !== "svg") {
		throw new GuiError("invalid", "Root element must be <svg>");
	}

	// Validate root attributes too (no on*, no href, no unsafe values).
	for (const attr of Array.from(root.attributes)) {
		const name = attr.name;
		if (name.toLowerCase().startsWith("on")) {
			throw new GuiError("invalid", `Event handler attribute not allowed: ${name}`);
		}
		if (name === "href" || name === "xlink:href") {
			throw new GuiError("invalid", `External reference attribute not allowed: ${name}`);
		}
		if (ALLOWED_ATTRS.has(name)) {
			sanitizeValue(name, attr.value, idPrefix);
		}
	}

	const viewBox = root.getAttribute("viewBox")?.trim() || "0 0 24 24";
	const rootAttr = (name: string) => {
		const raw = root.getAttribute(name);
		return raw === null ? undefined : sanitizeValue(name, raw, idPrefix);
	};
	const fill = rootAttr("fill");
	const stroke = rootAttr("stroke");
	const strokeWidth = rootAttr("stroke-width");
	const strokeLinecap = rootAttr("stroke-linecap") as SanitizedSvg["strokeLinecap"];
	const strokeLinejoin = rootAttr("stroke-linejoin") as SanitizedSvg["strokeLinejoin"];
	const stats = { drawables: 0 };
	const innerParts: string[] = [];
	for (const child of Array.from(root.children)) {
		const serialized = serializeSanitizedNode(child, idPrefix, stats);
		if (serialized !== null) innerParts.push(serialized);
	}
	if (stats.drawables === 0) {
		throw new GuiError("invalid", "SVG must contain at least one drawable shape");
	}
	return { viewBox, fill, stroke, strokeWidth, strokeLinecap, strokeLinejoin, innerHtml: innerParts.join("") };
}

let iconSeq = 0;

function CustomSvgIcon({ svg, className }: { svg: SanitizedSvg; className?: string }) {
	return (
		<svg
			aria-hidden="true"
			viewBox={svg.viewBox}
			fill={svg.fill ?? "currentColor"}
			stroke={svg.stroke}
			strokeWidth={svg.strokeWidth}
			strokeLinecap={svg.strokeLinecap}
			strokeLinejoin={svg.strokeLinejoin}
			className={cn("size-4 shrink-0", className)}
			// biome-ignore lint/security/noDangerouslySetInnerHtml: SVG is sanitized via strict DOMParser allowlist above.
			dangerouslySetInnerHTML={{ __html: svg.innerHtml }}
		/>
	);
}

export interface IconRegistry {
	readonly api: GuiIcons;
	resolve(name?: IconName, fallback?: SlotIcon): SlotIcon;
	readonly Icon: ComponentType<GuiIconProps>;
}

function useCustomIcon(
	store: { subscribe: (cb: () => void) => () => void; getState: () => { map: ReadonlyMap<string, SanitizedSvg> } },
	name: IconName,
) {
	return useSyncExternalStore(
		store.subscribe,
		() => store.getState().map.get(name),
		() => store.getState().map.get(name),
	);
}

export function createIcons(instance: Activation): IconRegistry {
	const useRegistered = create<{ map: ReadonlyMap<string, SanitizedSvg> }>(() => ({ map: new Map() }));
	const pending = new Map<string, SanitizedSvg>();
	let published = false;

	const syncStore = () => {
		useRegistered.setState({ map: new Map(pending) });
	};

	instance.signal.addEventListener(
		"abort",
		() => {
			pending.clear();
			published = false;
			syncStore();
		},
		{ once: true },
	);

	instance.beforeCommit(() => {
		published = true;
		syncStore();
	});

	const api: GuiIcons = Object.freeze({
		register(name: string, svg: string): Dispose {
			if (published || instance.signal.aborted) throw new GuiError("stale");
			if (typeof name !== "string" || !VALID_ICON_NAME.test(name)) {
				throw new GuiError("invalid", `Invalid icon name: ${name}`);
			}
			if (pending.has(name)) {
				throw new GuiError("conflict", `Duplicate icon registration: ${name}`);
			}
			const prefix = `argon-icon-${++iconSeq}-`;
			const sanitized = sanitizeSvg(svg, prefix);
			pending.set(name, sanitized);
			return instance.onDispose(() => {
				if (!pending.delete(name)) return;
				if (published) syncStore();
			});
		},
	});

	const resolve = (name?: IconName, fallback: SlotIcon = Puzzle): SlotIcon => {
		if (!name) return fallback;
		// biome-ignore lint/correctness/noComponentHookFactories: Built once per icon lookup, not per render.
		return function ResolvedIcon({ className }) {
			const custom = useCustomIcon(useRegistered, name);
			if (custom) return <CustomSvgIcon svg={custom} className={className} />;
			const Target = Object.hasOwn(BUILTIN_ICONS, name) ? BUILTIN_ICONS[name as BuiltinIconName] : fallback;
			return <Target className={className} />;
		};
	};

	// biome-ignore lint/correctness/noComponentHookFactories: Built once per plugin activation, not per render.
	const Icon: ComponentType<GuiIconProps> = function HostIcon({ name, className }) {
		const custom = useCustomIcon(useRegistered, name);
		if (custom) return <CustomSvgIcon svg={custom} className={className} />;
		const Builtin = Object.hasOwn(BUILTIN_ICONS, name) ? BUILTIN_ICONS[name as BuiltinIconName] : Puzzle;
		return <Builtin className={cn("size-4 shrink-0", className)} />;
	};

	return { api, resolve, Icon };
}
