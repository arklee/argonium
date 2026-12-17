import type { AssistantBlock } from "@argonium/shared";
import { Check, Copy, Pencil, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ComposerEditor, type ComposerEditorHandle } from "@/components/ComposerEditor";
import { Button } from "@/components/ui/button";
import { foldForEditing, rememberSentFold } from "@/lib/pastes";
import { cn } from "@/lib/utils";

export function assistantText(blocks: AssistantBlock[]): string {
	return blocks.flatMap((block) => (block.type === "text" && block.text.trim() ? [block.text] : [])).join("\n\n");
}

export function CopyButton({ text, className }: { text: string; className?: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	return (
		<Button
			variant="ghost"
			size="icon-sm"
			className={cn("text-muted-foreground", className)}
			title={t("common.copy")}
			aria-label={t("common.copy")}
			disabled={!text}
			onClick={() => {
				navigator.clipboard.writeText(text).then(
					() => {
						setCopied(true);
						setTimeout(() => setCopied(false), 1500);
					},
					() => toast.error(t("chat.copyFailed")),
				);
			}}
		>
			{copied ? <Check /> : <Copy />}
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
				className="min-h-16 px-2 py-1 text-[15px]"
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
