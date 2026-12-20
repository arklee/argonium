import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Copy, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { parseAnsi } from "@/lib/ansi";
import { readTerminalFont } from "@/lib/fonts";
import { getClient, useApp } from "@/stores/app";

const maxChars = 256 * 1024;

/** Only an open tab reads output. It never writes terminal input or moves the model's job_output cursor. */
export function JobLog({ sessionId, jobId, tty }: { sessionId: string; jobId: string; tty: boolean }) {
	const { t } = useTranslation();
	const connected = useApp((s) => s.connection?.status === "connected");
	const viewport = useRef<HTMLDivElement>(null);
	const text = useRef("");
	const [error, setError] = useState(false);

	const [partial, setPartial] = useState(false);
	const [hasOutput, setHasOutput] = useState(false);
	useEffect(() => {
		const element = viewport.current;
		if (!connected || !element || error) return;
		const client = getClient();
		let closed = false;
		let timer: ReturnType<typeof setTimeout>;
		let offset = 0;
		let decoder = new TextDecoder();
		const terminal = tty
			? new Terminal({
					disableStdin: true,
					cols: 100,
					rows: 30,
					scrollback: 4000,
					...readTerminalFont(),
					theme: { background: "#18181b", foreground: "#e4e4e7" },
				})
			: undefined;
		element.replaceChildren();
		terminal?.open(element);
		const fonts =
			terminal &&
			new MutationObserver(() => {
				const font = readTerminalFont();
				if (font.fontFamily !== terminal.options.fontFamily || font.fontSize !== terminal.options.fontSize)
					terminal.options = font;
			});
		fonts?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
		text.current = "";

		setPartial(false);
		setHasOutput(false);
		async function next() {
			if (!element || closed) return;
			try {
				const frame = await client.request("sessions.jobLog", { sessionId, jobId, offset });
				if (closed) return;
				if (frame.from !== offset) {
					setPartial(true);
					decoder = new TextDecoder();
					text.current = "";
					terminal?.reset();
				}
				const done = frame.ended && frame.next >= frame.bytes;
				const chunk = decoder.decode(
					Uint8Array.from(atob(frame.data), (char) => char.charCodeAt(0)),
					{ stream: !done },
				);
				offset = frame.next;
				if (chunk) {
					setHasOutput(true);
					const combined = text.current + chunk;
					if (combined.length > maxChars) setPartial(true);
					text.current = combined.slice(-maxChars);
					if (terminal) terminal.write(chunk);
					else {
						const bottom = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
						element.textContent = text.current;
						if (bottom) element.scrollTop = element.scrollHeight;
					}
				}
				if (!done) timer = setTimeout(next, offset < frame.bytes ? 16 : 500);
			} catch {
				if (!closed) setError(true);
			}
		}
		void next();
		return () => {
			closed = true;
			clearTimeout(timer);
			fonts?.disconnect();
			terminal?.dispose();
		};
	}, [connected, sessionId, jobId, tty, error]);
	async function copy() {
		try {
			await navigator.clipboard.writeText(
				tty
					? parseAnsi(text.current)
							.map((s) => s.text)
							.join("")
					: text.current,
			);
			toast.success(t("jobs.copied"));
		} catch {
			toast.error(t("chat.copyFailed"));
		}
	}
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-9 shrink-0 items-center gap-2 px-3 text-xs text-muted-foreground">
				<span className="min-w-0 flex-1 truncate">
					{!connected
						? t("jobs.disconnected")
						: error
							? t("jobs.readError")
							: partial
								? t("jobs.tail")
								: t("jobs.output")}
				</span>
				{error && (
					<button
						type="button"
						className="inline-flex items-center gap-1 hover:text-foreground"
						onClick={() => setError(false)}
					>
						<RefreshCw className="size-3.5" />
						{t("jobs.retry")}
					</button>
				)}
				<button
					type="button"
					className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-40"
					disabled={!hasOutput}
					onClick={() => void copy()}
				>
					<Copy className="size-3.5" />
					{t("common.copy")}
				</button>
			</div>
			<div className="relative min-h-0 flex-1 bg-zinc-900 text-zinc-200">
				<div
					ref={viewport}
					className="fs-code absolute inset-0 select-text overflow-auto p-3 font-mono leading-(--code-line-height) break-all whitespace-pre-wrap [&_.xterm]:w-max"
				/>
				{!hasOutput && !error && (
					<span className="pointer-events-none absolute top-3 left-3 text-xs text-zinc-400">{t("jobs.noOutput")}</span>
				)}
			</div>
		</div>
	);
}
