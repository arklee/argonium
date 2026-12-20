import { Folder, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { FileIcon } from "@/components/FileIcon";
import { IMAGE_TYPES, readFileAsBase64, Thumbnail, toDataUrl } from "@/components/Images";
import { LoadingRing } from "@/components/LoadingRing";
import { Button } from "@/components/ui/button";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { type FileAttachment, hydrateFileAttachment, type PersistedFileAttachment } from "@/lib/file-attachments";
import { type DraggedPath, isAttachableImage } from "@/lib/file-drag";
import { formatBytes } from "@/lib/format";
import {
	beginImageSend,
	IMAGE_BUDGET_MB,
	type ImageAttachment,
	readDraftImage,
	removeImage,
	useImageDrafts,
} from "@/lib/image-drafts";
import { uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { getClient } from "@/stores/app";

export { fileReference } from "@/lib/file-attachments";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

export type { ImageAttachment } from "@/lib/image-drafts";

export interface UseAttachmentsOptions {
	sessionId: string;
	initialFiles?: readonly PersistedFileAttachment[];
	/**
	 * Optional seam for an inline editor: if it returns `true`, the file is handled by the caller
	 * (for example inserted as an inline tag) and not kept in the top attachment strip.
	 */
	onFileReady?: (file: FileAttachment) => boolean;
}

/**
 * Pasted, dropped or picked files. Images ride along with the prompt (pi resizes them for the
 * model); other files are uploaded to the backend machine (or keep their workspace path) and shown
 * as attachment chips until sent.
 */
export function useAttachments(options: UseAttachmentsOptions) {
	const { t } = useTranslation();
	const { sessionId } = options;
	const draft = useImageDrafts((drafts) => drafts.get(sessionId));
	const images = draft?.slots.flatMap((slot) => slot.image ?? []) ?? [];
	const reading = draft?.slots.filter((slot) => !slot.image) ?? [];
	const onFull = useCallback(() => {
		toast.error(t("attachments.imageDraftFull", { limit: IMAGE_BUDGET_MB }), { id: "image-budget" });
	}, [t]);
	const [files, setFiles] = useState<FileAttachment[]>(() => options.initialFiles?.map(hydrateFileAttachment) ?? []);
	const removedIdsRef = useRef(new Set<string>());
	const onFileReadyRef = useRef(options.onFileReady);
	onFileReadyRef.current = options.onFileReady;

	const addFiles = useCallback(
		async (picked: File[]) => {
			// Claim every image before awaiting any uploads, including mixed file/image drops.
			for (const file of picked) {
				if (!IMAGE_TYPES.has(file.type)) continue;
				if (file.size > MAX_IMAGE_BYTES) {
					toast.error(t("attachments.tooLarge", { file: file.name, limit: 20 }));
					continue;
				}
				void readDraftImage(
					sessionId,
					file.name,
					file.size,
					async () => ({ mimeType: file.type, data: await readFileAsBase64(file) }),
					onFull,
				).catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
			}
			for (const file of picked) {
				if (IMAGE_TYPES.has(file.type)) continue;

				if (file.size > MAX_FILE_BYTES) {
					toast.error(t("attachments.tooLarge", { file: file.name, limit: 25 }));
					continue;
				}

				const id = crypto.randomUUID();
				const placeholder: FileAttachment = {
					id,
					name: file.name,
					ref: "",
					openPath: "",
					isDir: false,
					source: "upload",
					size: file.size,
					status: "uploading",
					progress: 0,
				};
				setFiles((list) => [...list, placeholder]);

				try {
					const { path } = await uploadFile(getClient(), file, (sent, total) => {
						const progress = total > 0 ? sent / total : 0;
						setFiles((list) => list.map((item) => (item.id === id ? { ...item, progress } : item)));
					});
					if (removedIdsRef.current.has(id)) continue;
					const ready: FileAttachment = {
						...placeholder,
						ref: path,
						openPath: path,
						status: "ready",
						progress: 1,
					};
					if (onFileReadyRef.current?.(ready)) {
						setFiles((list) => list.filter((item) => item.id !== id));
					} else {
						setFiles((list) => list.map((item) => (item.id === id ? ready : item)));
					}
				} catch (error) {
					setFiles((list) => list.filter((item) => item.id !== id));
					toast.error(error instanceof Error ? error.message : String(error));
				}
			}
		},
		[t, sessionId, onFull],
	);

	/** A file or directory dragged from the side panel's file tree: already on the backend machine. */
	const addBackendPath = useCallback(
		async (item: DraggedPath, signal?: AbortSignal) => {
			if (item.isDir || !isAttachableImage(item.name)) {
				const attachment: FileAttachment = {
					id: crypto.randomUUID(),
					name: item.name,
					ref: item.ref,
					openPath: item.path,
					isDir: item.isDir,
					source: "workspace",
					status: "ready",
				};
				if (onFileReadyRef.current?.(attachment)) return;
				setFiles((list) =>
					list.some((existing) => existing.status === "ready" && existing.ref === attachment.ref)
						? list
						: [...list, attachment],
				);
				return;
			}
			// The route must be live at dispatch. Once reserved, the read belongs to that session.
			if (signal?.aborted) return;
			try {
				await readDraftImage(
					sessionId,
					item.name,
					10 * 1024 * 1024,
					async () => {
						const content = await getClient().request("fs.readFile", { target: item.path, literal: true });
						if ("unchanged" in content || content.kind !== "image" || !content.image) {
							throw new Error(t("attachments.tooLarge", { file: item.name, limit: 10 }));
						}
						return content.image;
					},
					onFull,
				);
			} catch (error) {
				if (signal?.aborted) return;
				toast.error(
					t("files.dropRead", { file: item.name, error: error instanceof Error ? error.message : String(error) }),
				);
			}
		},
		[t, sessionId, onFull],
	);

	const readyFiles = useMemo(() => files.filter((file) => file.status === "ready"), [files]);
	const uploading = useMemo(() => files.some((file) => file.status === "uploading"), [files]);

	const removeFile = useCallback((id: string) => {
		removedIdsRef.current.add(id);
		setFiles((list) => list.filter((file) => file.id !== id));
	}, []);

	const clearFiles = useCallback(() => {
		removedIdsRef.current.clear();
		setFiles([]);
	}, []);

	return {
		images,
		reading,
		files,
		readyFiles,
		uploading: uploading || reading.length > 0 || !!draft?.sending,
		addFiles,
		addBackendPath,
		removeImage: (id: string) => removeImage(sessionId, id),
		removeFile,
		clearFiles,
		beginImageSend: () => beginImageSend(sessionId, draft),
	};
}

/** Compact clickable file/directory pill used in user message bubbles (and reusable for inline tags). */
export function FileTag({
	name,
	title,
	openTarget,
	relativeTo,
	isDir = false,
	className,
}: {
	name: string;
	title: string;
	openTarget?: string;
	relativeTo?: string;
	isDir?: boolean;
	className?: string;
}) {
	const files = useFileNavigation();
	const icon = isDir ? (
		<Folder className="size-3.5 shrink-0 text-muted-foreground" />
	) : (
		<FileIcon name={name} className="size-3.5 shrink-0" />
	);
	const baseClass = cn(
		"inline-flex max-w-52 items-center gap-1.5 rounded-md border bg-muted/60 px-2 py-1 text-xs font-medium text-foreground",
		className,
	);
	if (!isDir && openTarget && files) {
		return (
			<button
				type="button"
				title={title}
				onClick={() => files.open({ target: openTarget, relativeTo })}
				className={cn(baseClass, "transition-colors hover:bg-muted")}
			>
				{icon}
				<span className="truncate">{name}</span>
			</button>
		);
	}
	return (
		<span title={title} className={baseClass}>
			{icon}
			<span className="truncate">{name}</span>
		</span>
	);
}

export function AttachmentStrip({
	images,
	reading,
	files,
	onRemoveImage,
	onRemoveFile,
}: {
	images: ImageAttachment[];
	reading: { id: string; name: string }[];
	files: FileAttachment[];
	onRemoveImage: (id: string) => void;
	onRemoveFile: (id: string) => void;
}) {
	const { t } = useTranslation();
	const navigation = useFileNavigation();
	if (images.length === 0 && !reading.length && files.length === 0) return null;
	return (
		<div className="flex flex-wrap items-center gap-2 px-3 pt-3">
			{reading.map((slot) => (
				<Button
					key={slot.id}
					variant="secondary"
					className="size-16"
					title={t("attachments.remove", { file: slot.name })}
					onClick={() => onRemoveImage(slot.id)}
				>
					<LoadingRing />
					<X />
				</Button>
			))}
			{images.map((image) => (
				<div key={image.id} className="group relative">
					<Thumbnail src={toDataUrl(image)} filename={image.name || undefined} className="size-16" />
					<Button
						variant="secondary"
						size="icon-xs"
						title={t("attachments.remove", { file: image.name || t("images.alt") })}
						onClick={() => onRemoveImage(image.id)}
						className="absolute -top-1.5 -right-1.5 size-5 rounded-full opacity-0 shadow group-hover:opacity-100 focus-visible:opacity-100"
					>
						<X />
					</Button>
				</div>
			))}
			{files.map((file) => {
				const isUploading = file.status === "uploading";
				const canOpen = file.status === "ready" && !file.isDir && Boolean(file.openPath);
				const subtitle = isUploading
					? file.progress !== undefined && file.progress > 0
						? t("attachments.uploadingPercent", { percent: String(Math.round(file.progress * 100)) })
						: t("attachments.uploading")
					: file.source === "workspace"
						? file.ref
						: file.size !== undefined
							? formatBytes(file.size)
							: undefined;
				const icon = isUploading ? (
					<LoadingRing className="text-muted-foreground" />
				) : file.isDir ? (
					<Folder className="size-4 shrink-0 text-muted-foreground" />
				) : (
					<FileIcon name={file.name} className="size-4 shrink-0" />
				);
				const body = (
					<>
						{icon}
						<span className="min-w-0">
							<span className="block truncate text-xs font-medium">{file.name}</span>
							{subtitle && <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>}
						</span>
					</>
				);
				return (
					<div
						key={file.id}
						className="group relative flex h-12 max-w-56 items-center gap-2 rounded-lg border bg-muted/40 pr-3 pl-2.5 text-left"
					>
						{canOpen && navigation ? (
							<button
								type="button"
								onClick={() => navigation.open({ target: file.openPath })}
								className="flex min-w-0 items-center gap-2 text-left"
								title={file.ref || file.name}
							>
								{body}
							</button>
						) : (
							<div className="flex min-w-0 items-center gap-2 text-left" title={file.ref || file.name}>
								{body}
							</div>
						)}
						<Button
							variant="secondary"
							size="icon-xs"
							aria-label={t("attachments.remove", { file: file.name })}
							title={t("attachments.remove", { file: file.name })}
							onClick={() => onRemoveFile(file.id)}
							className="absolute -top-1.5 -right-1.5 size-5 rounded-full opacity-0 shadow group-hover:opacity-100 focus-visible:opacity-100"
						>
							<X />
						</Button>
					</div>
				);
			})}
		</div>
	);
}
