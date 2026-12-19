import type { HighlightOptions } from "@streamdown/code";
import { type CSSProperties, startTransition, useEffect, useMemo, useState } from "react";
import type { CodeHighlighterPlugin } from "streamdown";
import { languageFor } from "@/lib/file-links";
import { useShikiThemes } from "@/lib/theme";
import { highlighter } from "./highlight-client";
import { type BundledLanguage, highlightBlocks, type Source, type ThemedToken } from "./highlight-types";

export type { ThemedToken } from "./highlight-types";

declare const __HIGHLIGHT_LANGUAGES__: BundledLanguage[];
const languages = new Set<string>(__HIGHLIGHT_LANGUAGES__);

export function resolveHighlightLanguage(language?: string, path?: string): BundledLanguage | undefined {
	const supports = (lang: string) => languages.has(lang);
	if (language) {
		const trimmed = language.trim().toLowerCase();
		return trimmed && supports(trimmed) ? (trimmed as BundledLanguage) : undefined;
	}
	if (path) {
		const inferred = languageFor(path, supports);
		return inferred ? (inferred as BundledLanguage) : undefined;
	}
	return undefined;
}

export function tokenStyle(token: ThemedToken): CSSProperties {
	const style: Record<string, string> = {};
	if (token.color) style["--shiki-light"] = token.color;
	if (token.htmlStyle) {
		for (const [key, value] of Object.entries(token.htmlStyle)) {
			if (key === "background-color" || key === "--shiki-dark-bg") continue;
			if (key === "color") style["--shiki-light"] = value;
			else if (key === "font-style") style.fontStyle = value;
			else if (key === "font-weight") style.fontWeight = value;
			else if (key === "text-decoration") style.textDecoration = value;
			else style[key] = value;
		}
	}
	return style as CSSProperties;
}

// Streamdown discards callbacks for superseded fences. Always show the current plain text while waiting.
export const settledCode: CodeHighlighterPlugin = {
	name: "shiki",
	type: "code-highlighter",
	getThemes: () => ["github-light", "github-dark"],
	getSupportedLanguages: () => [...languages],
	supportsLanguage: (language) => !!resolveHighlightLanguage(language),
	highlight(options, report) {
		const language = resolveHighlightLanguage(options.language);
		if (!options.isIncomplete && language) {
			const blocks = highlightBlocks(options.code);
			if (blocks.length) {
				const request = highlighter.prepare({ blocks, language, themes: options.themes as HighlightOptions["themes"] });
				if (request.result) return request.result;
				if (report) request.subscribe?.((result) => startTransition(() => report(result)));
			}
		}
		return { tokens: options.code.split("\n").map((content) => [{ content }]) };
	},
};

export function useHighlightedLines(source: Source, language?: string, path?: string): ThemedToken[][] | undefined {
	const lang = resolveHighlightLanguage(language, path);
	const themes = useShikiThemes();
	const request = useMemo(() => {
		if (!lang) return;
		const blocks = highlightBlocks(source);
		if (blocks.length) return highlighter.prepare({ blocks, language: lang, themes });
	}, [source, lang, themes]);
	const [result, setResult] = useState<{ request: typeof request; lines: ThemedToken[][] }>();
	useEffect(() => {
		return request?.subscribe?.(({ tokens }) => {
			startTransition(() => setResult({ request, lines: tokens }));
		});
	}, [request]);
	return request?.result?.tokens ?? (result && result.request === request ? result.lines : undefined);
}
