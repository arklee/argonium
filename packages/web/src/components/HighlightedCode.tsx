import { Fragment, type ReactNode } from "react";
import { type ThemedToken, tokenStyle, useHighlightedLines } from "@/lib/syntax-highlight";

export function HighlightedTokens({
	tokens,
	fallback,
}: {
	tokens: readonly ThemedToken[] | undefined;
	fallback: string;
}) {
	if (!tokens) return <>{fallback}</>;
	return (
		<>
			{tokens.map((token, i) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional within a line
					key={i}
					className="argon-code-token"
					style={tokenStyle(token)}
				>
					{token.content}
				</span>
			))}
		</>
	);
}

export interface HighlightedCodeProps {
	code: string;
	language?: string;
	path?: string;
	prefix?: ReactNode;
	className?: string;
}

export function HighlightedCode({ code: source, language, path, prefix, className }: HighlightedCodeProps) {
	const lines = useHighlightedLines(source, language, path);
	return (
		<pre className={className}>
			{prefix}
			{lines
				? lines.map((line, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
						<Fragment key={i}>
							{i > 0 ? "\n" : null}
							<HighlightedTokens tokens={line} fallback="" />
						</Fragment>
					))
				: source}
		</pre>
	);
}
