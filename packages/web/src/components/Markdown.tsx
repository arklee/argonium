import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import "katex/dist/katex.min.css";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
	type Components,
	defaultComponents,
	defaultRehypePlugins,
	parseMarkdownIntoBlocks,
	Streamdown,
} from "streamdown";
import { MarkdownFileLink } from "@/components/FileLink";
import { ImageContextMenu } from "@/components/Images";
import { RenderBoundary } from "@/components/RenderBoundary";
import { t } from "@/i18n";
import { fileLinkTarget, rehypeFileLinks } from "@/lib/file-links";
import { normalizeMath } from "@/lib/math-delimiters";
import { useSmoothText } from "@/lib/smooth-text";
import { useShikiThemes } from "@/lib/theme";
import { useRemoteEnvironmentName } from "@/stores/desktop";

// Single-dollar inline math is on; normalizeMath escapes dollars that do not pair (currency) before parsing.
const plugins = { code, cjk, math: createMathPlugin({ singleDollarTextMath: true }) };
// Code blocks are flat cards without line numbers; copying is enough (see .argon-markdown in index.css).
const controls = { code: { copy: true, download: false } } as const;

// File links are wrapped before Streamdown's sanitize/harden steps would drop them (see file-links.ts).
const rehypePlugins = [rehypeFileLinks, ...Object.values(defaultRehypePlugins)];

/**
 * Streamdown keeps the whole text in one block once it sees a footnote (`[^id]`) or a link reference definition
 * (`[id]: url`), since those must be parsed together with their references. While streaming that means
 * re-parsing the entire reply on every commit (quadratic; a 17k-char reply kept the renderer at 60-75% CPU).
 * So while streaming, split as if they were absent: mask their `[` with a same-length private-use char, split,
 * then unmask each block. They show as plain text until the reply finishes, when the default splitter renders
 * them properly.
 */
const BRACKET_MASK = "\uE000";
const LINK_DEFINITION = /^( {0,3})\[(?=[^\]\n]+\]:)/gm;
const needsMasking = (markdown: string) => markdown.includes("[^") || /^ {0,3}\[[^\]\n]+\]:/m.test(markdown);
function splitWhileStreaming(markdown: string): string[] {
	if (markdown.includes(BRACKET_MASK)) return parseMarkdownIntoBlocks(markdown);
	const masked = markdown.replaceAll("[^", `${BRACKET_MASK}^`).replace(LINK_DEFINITION, `$1${BRACKET_MASK}`);
	return parseMarkdownIntoBlocks(masked).map((block) => block.replaceAll(BRACKET_MASK, "["));
}

/**
 * Streamdown's link, except file links (decisions D22): those open in the file panel, resolved
 * against `cwd` (the active session's when absent), instead of the external-link dialog.
 */
function markdownComponents(cwd: string | undefined, remoteName: string | undefined, allowFiles: boolean): Components {
	const DefaultLink = defaultComponents.a;
	const DefaultImg = defaultComponents.img;
	return {
		a: (props) => {
			const target = typeof props.href === "string" ? fileLinkTarget(props.href) : undefined;
			if (target === undefined) {
				// On a remote environment, localhost is the remote machine; opening it here would show this
				// computer's server instead (docs/remote.md "执行环境与本机边界"). Say so before opening.
				if (remoteName && typeof props.href === "string" && isLoopbackUrl(props.href)) {
					const href = props.href;
					return (
						<button
							type="button"
							data-streamdown="link"
							title={t("markdown.remoteLocalhost", { name: remoteName })}
							onClick={() =>
								toast.warning(t("markdown.remoteLocalhost", { name: remoteName }), {
									duration: 10_000,
									action: { label: t("markdown.openAnyway"), onClick: () => window.open(href, "_blank") },
								})
							}
							className="wrap-anywhere appearance-none text-start font-medium text-primary underline decoration-dashed"
						>
							{props.children}
						</button>
					);
				}
				return DefaultLink ? <DefaultLink {...props} /> : <a {...props} />;
			}
			if (!allowFiles) return <span title={target}>{props.children}</span>;
			return (
				<MarkdownFileLink target={target} cwd={cwd}>
					{props.children}
				</MarkdownFileLink>
			);
		},
		img: (props) => {
			const element = DefaultImg ? <DefaultImg {...props} /> : <img {...props} alt={props.alt ?? ""} />;
			// Only real image sources: while streaming, streamdown passes a placeholder src for incomplete images.
			if (typeof props.src !== "string" || !/^(data:image\/|https?:|blob:)/i.test(props.src)) return element;
			return (
				<ImageContextMenu src={props.src}>
					<span className="inline-block max-w-full">{element}</span>
				</ImageContextMenu>
			);
		},
	};
}

function isLoopbackUrl(href: string): boolean {
	try {
		const url = new URL(href);
		if (url.protocol !== "http:" && url.protocol !== "https:") return false;
		const host = url.hostname.replace(/^\[|\]$/g, "");
		return (
			host === "localhost" || host.endsWith(".localhost") || host === "0.0.0.0" || host === "::1" || /^127\./.test(host)
		);
	} catch {
		return false;
	}
}

interface MarkdownProps {
	text: string;
	streaming?: boolean;
	/** Base for relative file links; the active session's cwd when absent. */
	cwd?: string;
	/** Third-party conversation text carries no workspace authority, even for file:// links. */
	allowFiles?: boolean;
}

/** Markdown that falls back to plain text if rendering fails (it never takes the transcript down with it). */
export const Markdown = memo(function Markdown(props: MarkdownProps) {
	return (
		<RenderBoundary fallback={() => <p className="argon-markdown whitespace-pre-wrap">{props.text}</p>}>
			<MarkdownContent {...props} />
		</RenderBoundary>
	);
});

function MarkdownContent({ text, streaming, cwd, allowFiles = true }: MarkdownProps) {
	const { t } = useTranslation();
	const smooth = useSmoothText(text, Boolean(streaming));
	const source = useMemo(() => normalizeMath(smooth.text), [smooth.text]);
	const translations = useMemo(
		() => ({
			...t("markdown", { returnObjects: true }),
			close: t("common.close"),
			mermaidFormatMmd: "MMD",
			mermaidFormatPng: "PNG",
			mermaidFormatSvg: "SVG",
			tableFormatCsv: "CSV",
			tableFormatMarkdown: "Markdown",
			tableFormatTsv: "TSV",
		}),
		[t],
	);
	const remoteName = useRemoteEnvironmentName();
	const shikiTheme = useShikiThemes();
	const components = useMemo(() => markdownComponents(cwd, remoteName, allowFiles), [cwd, remoteName, allowFiles]);
	const animating = Boolean(streaming) || smooth.pending;
	return (
		<Streamdown
			plugins={plugins}
			// Keep the incomplete-markdown handling on while the paced text is still catching up.
			isAnimating={animating}
			parseMarkdownIntoBlocksFn={animating && needsMasking(source) ? splitWhileStreaming : parseMarkdownIntoBlocks}
			className="argon-markdown"
			shikiTheme={shikiTheme}
			translations={translations}
			controls={controls}
			lineNumbers={false}
			rehypePlugins={rehypePlugins}
			components={components}
		>
			{source}
		</Streamdown>
	);
}
