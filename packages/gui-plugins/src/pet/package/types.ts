export const PET_STATES = ["idle", "sleep", "working", "attention", "done", "error", "drag", "poke"] as const;
export type PetState = (typeof PET_STATES)[number];
export type ImageType = "image/png" | "image/gif" | "image/webp" | "image/svg+xml";
/** One frame of a sprite sheet, in sheet pixels; duration in ms. */
export interface SkinFrame {
	x: number;
	y: number;
	w: number;
	h: number;
	duration: number;
}
export type SkinAnimation =
	| { kind: "image"; file: string }
	| { kind: "sheet"; file: string; frames: SkinFrame[]; direction: "forward" | "reverse" | "pingpong" };
/** Normalized manifest. idle is always present. */
export interface SkinManifest {
	version: 1;
	name: string;
	/** Display box of the pet at 100 % scale, CSS px. */
	size: { width: number; height: number };
	states: Partial<Record<PetState, SkinAnimation>> & { idle: SkinAnimation };
}
export interface SkinFile {
	type: ImageType;
	bytes: Uint8Array;
	width?: number;
	height?: number;
}
export interface PetPackage {
	manifest: SkinManifest;
	files: Record<string, SkinFile>;
}
export type SkinErrorCode =
	| "too_large"
	| "not_zip"
	| "corrupt"
	| "unsupported_compression"
	| "too_many_files"
	| "unsupported_file"
	| "bad_manifest"
	| "missing_file"
	| "no_idle"
	| "image_too_large"
	| "too_many_frames";
export class SkinError extends Error {
	readonly detail?: string;
	constructor(
		readonly code: SkinErrorCode,
		detail?: string,
	) {
		super(code);
		this.name = "SkinError";
		this.detail = detail?.slice(0, 120);
	}
}
