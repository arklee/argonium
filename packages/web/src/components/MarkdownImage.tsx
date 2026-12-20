import { Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MarkdownFileLink } from "@/components/FileLink";
import { Thumbnail, toDataUrl } from "@/components/Images";
import { fileLinkIconName } from "@/lib/file-links";
import { getClient, useApp } from "@/stores/app";

/** A live project file, not an attachment stored in the transcript. Never reuse it across connections. */
export function MarkdownImage({
	sessionId,
	cwd,
	target,
	alt,
}: {
	sessionId: string;
	cwd?: string;
	target: string;
	alt?: string;
}) {
	const connection = useApp((s) => s.connection);
	const path = fileLinkIconName(target);
	const filename = path.split(/[/\\]/).pop() || target;
	const request = useMemo(() => {
		// Older gateways ignore unknown parameters. Never fall back to an unrestricted automatic read.
		if (connection?.status !== "connected" || !connection.capabilities.includes("fs.inlineImage")) return;
		if (!/\.(png|jpe?g|gif|webp|svg)$/i.test(path)) return;
		return { connection, sessionId, target };
	}, [connection, sessionId, target, path]);
	const [result, setResult] = useState<{ request: NonNullable<typeof request>; src?: string }>();
	useEffect(() => {
		if (!request || request.connection !== useApp.getState().connection) return;
		const client = getClient();
		if (client.connection !== request.connection) return;
		let cancelled = false;
		const finish = (src?: string) => {
			if (!cancelled) setResult({ request, src });
		};
		client.request("fs.readFile", { target: request.target, inlineImageSessionId: request.sessionId }).then(
			(file) => finish("kind" in file && file.kind === "image" && file.image ? toDataUrl(file.image) : undefined),
			() => finish(),
		);
		return () => {
			cancelled = true;
		};
	}, [request]);

	if (request && request !== result?.request)
		return <Loader2 className="inline-block size-4 animate-spin" aria-label={alt || filename} />;
	if (request && result?.src) {
		return (
			<Thumbnail
				src={result.src}
				filename={filename}
				alt={alt || filename}
				onError={() => setResult({ request })}
				className="max-w-full cursor-zoom-in border-0 bg-transparent align-middle"
				imgClassName="h-auto max-h-96 w-auto max-w-full object-contain"
			/>
		);
	}
	return (
		<MarkdownFileLink target={target} cwd={cwd}>
			{filename}
		</MarkdownFileLink>
	);
}
