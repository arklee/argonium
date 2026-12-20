import { cjk } from "@streamdown/cjk";
import { memo, useEffect, useMemo, useState } from "react";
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
import { MarkdownImage } from "@/components/MarkdownImage";
import { RenderBoundary } from "@/components/RenderBoundary";
import { t } from "@/i18n";
import { openWebLink } from "@/lib/external-links";
import { fileLinkTarget, isWrappedFileLink, rehypeFileLinks } from "@/lib/file-links";
import { prepareMath } from "@/lib/math-delimiters";
import { useSmoothText } from "@/lib/smooth-text";
import { settledCode } from "@/lib/syntax-highlight";
import { useShikiThemes } from "@/lib/theme";
import { stableTail, streamingBlocks } from "@/lib/transcript/stream-blocks";
import { useRemoteEnvironmentName } from "@/stores/desktop";

const basePlugins = { code: settledCode, cjk };
type MathPlugin = typeof import("@/lib/markdown-math").math;
let loadedMath: MathPlugin | undefined;

function useMarkdownPlugins(hasMath: boolean) {
	const [math, setMath] = useState(loadedMath);
	useEffect(() => {
		if (!hasMath || math) return;
		let active = true;
		void import("@/lib/markdown-math")
			.then((module) => {
				loadedMath = module.math;
				if (active) setMath(module.math);
			})
			.catch(() => {
				/* Keep the Markdown readable when the optional chunk is unavailable. */
			});
		return () => {
			active = false;
		};
	}, [hasMath, math]);
	return useMemo(() => (math && hasMath ? { ...basePlugins, math } : basePlugins), [math, hasMath]);
}
// Code blocks are flat cards without line numbers; copying is enough (see .argon-markdown in index.css).
const controls = { code: { copy: true, download: false } } as const;

// useSmoothText already paces bursts. Don't queue an extra delay per word (or per Chinese character).
const revealWords = { animation: "fadeIn", duration: 160, easing: "ease-out", stagger: 0 } as const;

// File links are wrapped before Streamdown's sanitize/harden steps would drop them (see file-links.ts).
const rehypePlugins = [rehypeFileLinks, ...Object.values(defaultRehypePlugins)];
const replyPlugins = [() => rehypeFileLinks({ images: true }), ...Object.values(defaultRehypePlugins)];

/**
 * Streamdown's link, except file links (decisions D22): those open in the file panel, resolved
 * against `cwd` (the active session's when absent), instead of the external-link dialog.
 */
function markdownComponents(
	cwd: string | undefined,
	remoteName: string | undefined,
	allowFiles: boolean,
	replySessionId?: string,
): Components {
	const DefaultLink = defaultComponents.a;
	const DefaultImg = defaultComponents.img;
	return {
		a: (props) => {
			const target = typeof props.href === "string" ? fileLinkTarget(props.href) : undefined;
			if (target === undefined) {
				if (typeof props.href === "string" && isWrappedFileLink(props.href)) return <span>{props.children}</span>;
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
									action: { label: t("markdown.openAnyway"), onClick: () => void openWebLink(href) },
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
			if (typeof props.src === "string" && isWrappedFileLink(props.src)) {
				const target = fileLinkTarget(props.src);
				if (!target || !allowFiles || !replySessionId) return <span>{props.alt}</span>;
				return <MarkdownImage sessionId={replySessionId} cwd={cwd} target={target} alt={props.alt} />;
			}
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
	/** Only fresh replies, never an in-progress message reopened from history. */
	reveal?: boolean;
	/** Base for relative file links; the active session's cwd when absent. */
	cwd?: string;
	/** Third-party conversation text carries no workspace authority, even for file:// links. */
	allowFiles?: boolean;
	/** Explicit opt-in: tools, external transcripts and arbitrary Markdown must not trigger file reads. */
	replySessionId?: string;
}

/** Markdown that falls back to plain text if rendering fails (it never takes the transcript down with it). */
export const Markdown = memo(function Markdown(props: MarkdownProps) {
	return (
		<RenderBoundary fallback={() => <p className="argon-markdown whitespace-pre-wrap">{props.text}</p>}>
			<MarkdownContent {...props} />
		</RenderBoundary>
	);
});

function MarkdownContent({ text, streaming, reveal, cwd, allowFiles = true, replySessionId }: MarkdownProps) {
	const { t } = useTranslation();
	const smooth = useSmoothText(text, Boolean(streaming));
	const animating = Boolean(streaming) || smooth.pending;
	const split = useMemo(streamingBlocks, []);
	const { source, hasMath } = useMemo(
		() => prepareMath(animating ? stableTail(smooth.text) : smooth.text),
		[smooth.text, animating],
	);
	const plugins = useMarkdownPlugins(hasMath);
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
	const components = useMemo(
		() => markdownComponents(cwd, remoteName, allowFiles, replySessionId),
		[cwd, remoteName, allowFiles, replySessionId],
	);

	return (
		<Streamdown
			plugins={plugins}
			// Keep the incomplete-markdown handling on while the paced text is still catching up.
			isAnimating={animating}
			// Bound the extra span count for long streams. Pacing continues without the word effect.
			animated={reveal && text.length <= 2048 && revealWords}
			parseMarkdownIntoBlocksFn={animating ? split : parseMarkdownIntoBlocks}
			className="argon-markdown"
			shikiTheme={shikiTheme}
			translations={translations}
			controls={controls}
			lineNumbers={false}
			rehypePlugins={allowFiles && replySessionId ? replyPlugins : rehypePlugins}
			components={components}
		>
			{source}
		</Streamdown>
	);
}
