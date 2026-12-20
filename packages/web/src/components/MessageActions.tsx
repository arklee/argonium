import type { AssistantBlock } from "@argonium/shared";
import { Check, Copy } from "@openai/apps-sdk-ui/components/Icon";
import { Pencil, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ComposerEditor, type ComposerEditorHandle } from "@/components/ComposerEditor";
import { IconSwap } from "@/components/IconSwap";
import { Button } from "@/components/ui/button";
import { copyClipboardText } from "@/lib/clipboard";
import { foldForEditing, rememberSentFold } from "@/lib/pastes";
import { cn } from "@/lib/utils";

export function assistantText(blocks: AssistantBlock[]): string {
	return blocks.flatMap((block) => (block.type === "text" && block.text.trim() ? [block.text] : [])).join("\n\n");
}

export function CopyButton({ text, className }: { text: string; className?: string }) {
	const { t } = useTranslation();
	const [copies, setCopies] = useState(0);
	useEffect(() => {
		if (!copies) return;
		const timeout = setTimeout(() => setCopies(0), 1500);
		return () => clearTimeout(timeout);
	}, [copies]);
	const label = t(copies ? "markdown.copied" : "common.copy");
	return (
		<Button
			variant="ghost"
			size="icon-sm"
			className={cn("text-muted-foreground", className)}
			title={label}
			aria-label={label}
			disabled={!text}
			onClick={() => void copyClipboardText(text, () => setCopies((count) => count + 1))}
		>
			<IconSwap icon={copies ? Check : Copy} state={copies ? "copied" : "copy"} className="size-4" />
		</Button>
	);
}

export function IconAction({
	title,
	icon: Icon,
	onClick,
	disabled,
}: {
	title: string;
	icon: typeof Pencil;
	onClick: () => void;
	disabled?: boolean;
}) {
	return (
		<Button
			variant="ghost"
			size="icon-sm"
			className="text-muted-foreground"
			title={title}
			aria-label={title}
			disabled={disabled}
			onClick={onClick}
		>
			<Icon />
		</Button>
	);
}

export { Pencil, RotateCcw };

/** Inline editor for re-sending a user message. Enter sends (IME-safe), Escape cancels. */
export function MessageEditor({
	initial,
	onCancel,
	onSubmit,
}: {
	initial: string;
	onCancel: () => void;
	onSubmit: (text: string) => Promise<void>;
}) {
	const { t } = useTranslation();
	// Large blocks of the sent text fold into paste markers again, as when they were pasted.
	const [folded] = useState(() => foldForEditing(initial));
	const [text, setText] = useState(folded.text);
	const editorRef = useRef<ComposerEditorHandle>(null);
	const [sending, setSending] = useState(false);
	const submit = async () => {
		const snapshot = editorRef.current?.getSnapshot();
		const value = (snapshot?.expanded ?? text).trim();
		if (!value || sending) return;
		if (snapshot) rememberSentFold(value, snapshot.text.trim(), snapshot.pastes);
		setSending(true);
		try {
			await onSubmit(value);
		} catch {
			setSending(false); // the store already showed the error; keep editing
		}
	};
	return (
		<div className="w-full max-w-[85%] rounded-2xl border bg-background p-2 shadow-sm">
			<ComposerEditor
				ref={editorRef}
				initialText={folded.text}
				initialPastes={folded.pastes}
				onChange={(snapshot) => setText(snapshot.text)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.shiftKey) {
						e.preventDefault();
						void submit();
						return true;
					}
					if (e.key === "Escape") {
						e.preventDefault();
						onCancel();
						return true;
					}
					return false;
				}}
				className="min-h-16 px-2 py-1 text-[length:var(--content-font-size)]"
				autoFocus
			/>
			<div className="mt-1 flex items-center justify-between gap-2">
				<span className="px-1 text-xs text-muted-foreground">{t("chat.editHint")}</span>
				<div className="flex gap-1.5">
					<Button variant="ghost" size="sm" onClick={onCancel} disabled={sending}>
						{t("common.cancel")}
					</Button>
					<Button size="sm" onClick={() => void submit()} disabled={!text.trim() || sending}>
						{t("common.send")}
					</Button>
				</div>
			</div>
		</div>
	);
}
