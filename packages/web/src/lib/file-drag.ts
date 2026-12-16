/**
 * Dragging a file or directory from the side panel's file tree into the composer (decisions D26). The
 * path stays on the backend machine: the composer inserts an `@ref` for it, or reads an image through
 * fs.readFile and attaches it.
 */
export const BACKEND_PATH_TYPE = "application/x-argon-backend-path";

export interface DraggedPath {
	/** Backend path, for fs.readFile. */
	path: string;
	/** What the prompt references: the path relative to the session cwd, `/`-separated. */
	ref: string;
	name: string;
	isDir: boolean;
}

export function setDraggedPath(transfer: DataTransfer, item: DraggedPath): void {
	transfer.effectAllowed = "copy";
	transfer.setData(BACKEND_PATH_TYPE, JSON.stringify(item));
	transfer.setData("text/plain", item.ref);
}

export function hasDraggedPath(transfer: DataTransfer): boolean {
	return transfer.types.includes(BACKEND_PATH_TYPE);
}

export function readDraggedPath(transfer: DataTransfer): DraggedPath | undefined {
	try {
		const value = JSON.parse(transfer.getData(BACKEND_PATH_TYPE)) as Partial<DraggedPath>;
		if (typeof value.path !== "string" || typeof value.ref !== "string") return undefined;
		return { path: value.path, ref: value.ref, name: value.name ?? value.ref, isDir: value.isDir === true };
	} catch {
		return undefined;
	}
}

/** Images the model takes as attachments, by name (the bytes are read on drop). */
export function isAttachableImage(name: string): boolean {
	return /\.(png|jpe?g|gif|webp)$/i.test(name);
}
