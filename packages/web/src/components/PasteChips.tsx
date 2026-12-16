import { ClipboardPaste, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { lineCount, type Paste } from "@/lib/pastes";

/** Cards for the large pastes folded into markers in a composer: preview the text, or remove it. */
export function PasteChips({ pastes, onRemove }: { pastes: readonly Paste[]; onRemove: (id: number) => void }) {
	const { t } = useTranslation();
	const [preview, setPreview] = useState<Paste>();
	if (pastes.length === 0) return null;
	return (
		<>
			<div className="flex flex-wrap items-center gap-2 px-3 pt-3">
				{pastes.map((paste) => (
					<div
						key={paste.id}
						className="group relative flex h-12 max-w-56 items-center gap-2 rounded-lg border bg-muted/40 pr-3 pl-2.5 text-left"
					>
						<button
							type="button"
							onClick={() => setPreview(paste)}
							className="flex min-w-0 items-center gap-2 text-left"
							title={paste.text.slice(0, 300)}
						>
							<ClipboardPaste className="size-4 shrink-0 text-muted-foreground" />
							<span className="min-w-0">
								<span className="block truncate text-xs font-medium">{t("composer.pasteCard", { id: paste.id })}</span>
								<span className="block truncate text-xs text-muted-foreground">
									{t("composer.pasteSize", { lines: lineCount(paste.text), chars: paste.text.length })}
								</span>
							</span>
						</button>
						<Button
							variant="secondary"
							size="icon-xs"
							aria-label={t("composer.pasteRemove", { id: paste.id })}
							title={t("composer.pasteRemove", { id: paste.id })}
							onClick={() => onRemove(paste.id)}
							className="absolute -top-1.5 -right-1.5 size-5 rounded-full opacity-0 shadow group-hover:opacity-100 focus-visible:opacity-100"
						>
							<X />
						</Button>
					</div>
				))}
			</div>
			<Dialog open={preview !== undefined} onOpenChange={(open) => !open && setPreview(undefined)}>
				<DialogContent className="max-w-3xl">
					<DialogTitle>{preview && t("composer.pastePreview", { id: preview.id })}</DialogTitle>
					<pre className="max-h-[60vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono fs-code leading-5 whitespace-pre-wrap break-all">
						{preview?.text}
					</pre>
				</DialogContent>
			</Dialog>
		</>
	);
}
