import type { ImageData } from "@argonium/shared";
import { Copy, Download, XIcon } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { LoadingRing } from "@/components/LoadingRing";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { copyImageToClipboard, saveImage } from "@/lib/image-actions";
import { loadSessionImages } from "@/lib/transcript/images";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";

export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function toDataUrl(image: ImageData): string {
	return `data:${image.mimeType};base64,${image.data}`;
}

export function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = String(reader.result ?? "");
			resolve(result.slice(result.indexOf(",") + 1));
		};
		reader.onerror = () => reject(reader.error ?? new Error(t("images.readFailed")));
		reader.readAsDataURL(file);
	});
}

function isInsideContextMenu(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest('[data-slot="context-menu-content"]') !== null;
}

function useImageActions(src: string, filename: string | undefined) {
	const { t } = useTranslation();
	const save = useCallback(() => {
		void saveImage(src, filename).catch(() => toast.error(t("images.saveFailed")));
	}, [src, filename, t]);
	const copy = useCallback(() => {
		void copyImageToClipboard(src).then(
			() => toast(t("images.copied")),
			() => toast.error(t("images.copyFailed"), { action: { label: t("images.save"), onClick: save } }),
		);
	}, [src, save, t]);
	return { copy, save };
}

export function ImageContextMenu({
	src,
	filename,
	children,
}: {
	src: string;
	filename?: string;
	children: ReactElement;
}) {
	const { t } = useTranslation();
	const { copy: handleCopy, save: handleSave } = useImageActions(src, filename);

	return (
		<ContextMenu>
			<ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
			<ContextMenuContent onClick={(e) => e.stopPropagation()}>
				<ContextMenuItem onSelect={handleCopy}>
					<Copy />
					{t("images.copy")}
				</ContextMenuItem>
				<ContextMenuItem onSelect={handleSave}>
					<Download />
					{t("images.save")}
				</ContextMenuItem>
			</ContextMenuContent>
		</ContextMenu>
	);
}

export function Thumbnail({
	src,
	filename,
	alt = "",
	onError,
	className,
	imgClassName,
}: {
	src: string;
	filename?: string;
	alt?: string;
	onError?: () => void;
	className?: string;
	imgClassName?: string;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const { copy: handleCopy, save: handleSave } = useImageActions(src, filename);

	return (
		<>
			<ImageContextMenu src={src} filename={filename}>
				<button
					type="button"
					onClick={() => setOpen(true)}
					className={cn("overflow-hidden rounded-lg border bg-muted", className)}
				>
					<img src={src} alt={alt} onError={onError} className={cn("size-full object-cover", imgClassName)} />
				</button>
			</ImageContextMenu>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent
					showCloseButton={false}
					className="max-w-[90vw] gap-2 p-2 sm:max-w-[90vw]"
					onPointerDownOutside={(e) => {
						if (isInsideContextMenu(e.target)) e.preventDefault();
					}}
					onInteractOutside={(e) => {
						if (isInsideContextMenu(e.target)) e.preventDefault();
					}}
					onKeyDown={(e) => {
						if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c") {
							e.preventDefault();
							handleCopy();
						}
					}}
				>
					<DialogTitle className="sr-only">{alt || t("images.alt")}</DialogTitle>
					<div className="flex items-center justify-end gap-1">
						<Button
							variant="ghost"
							size="icon-sm"
							title={t("images.copy")}
							aria-label={t("images.copy")}
							onClick={handleCopy}
						>
							<Copy />
						</Button>
						<Button
							variant="ghost"
							size="icon-sm"
							title={t("images.save")}
							aria-label={t("images.save")}
							onClick={handleSave}
						>
							<Download />
						</Button>
						<DialogClose asChild>
							<Button variant="ghost" size="icon-sm" title={t("common.close")} aria-label={t("common.close")}>
								<XIcon />
							</Button>
						</DialogClose>
					</div>
					<ImageContextMenu src={src} filename={filename}>
						<img src={src} alt={alt} className="max-h-[82vh] w-full object-contain" />
					</ImageContextMenu>
				</DialogContent>
			</Dialog>
		</>
	);
}

/** Images stored in the session (tool result or user message), loaded from the backend on demand. */
export function SessionImages({
	sessionId,
	toolCallId,
	itemId,
	count,
	className,
	large = false,
}: {
	sessionId: string;
	toolCallId?: string;
	itemId?: string;
	count: number;
	className?: string;
	/** Natural aspect ratio at a readable size (generated images) instead of small cropped thumbnails. */
	large?: boolean;
}) {
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	const target = useMemo(
		() => ({ connection, sessionId, toolCallId, itemId }),
		[connection, sessionId, toolCallId, itemId],
	);
	const [loaded, setLoaded] = useState<{ target: typeof target; images: ImageData[] }>();
	useEffect(() => {
		const { connection, ...ref } = target;
		if (connection?.status !== "connected" || useApp.getState().connection !== connection) return;
		const client = getClient();
		if (client.connection !== connection) return;
		let cancelled = false;
		loadSessionImages(client, ref).then(
			(images) => !cancelled && setLoaded({ target, images }),
			() => !cancelled && setLoaded({ target, images: [] }),
		);
		return () => {
			cancelled = true;
		};
	}, [target]);

	// React can retain this row when a session is replaced. Never paint the previous target's data.
	const images = loaded?.target === target ? loaded.images : connection?.status === "connected" ? undefined : [];
	if (images === undefined) {
		return (
			<div className={cn("flex items-center gap-1.5 text-xs text-muted-foreground", className)}>
				<LoadingRing className="size-3" /> {t("images.loadingCount", { count })}
			</div>
		);
	}
	if (images.length === 0) {
		return <p className={cn("text-xs text-muted-foreground", className)}>{t("images.count", { count })}</p>;
	}
	return (
		<div className={cn("flex flex-wrap gap-2", className)}>
			{images.map((image, i) => (
				<Thumbnail
					// biome-ignore lint/suspicious/noArrayIndexKey: images are positional
					key={i}
					src={toDataUrl(image)}
					className={large ? "max-w-sm" : "h-24 max-w-48"}
					imgClassName={large ? "h-auto max-h-96 object-contain" : undefined}
				/>
			))}
		</div>
	);
}
