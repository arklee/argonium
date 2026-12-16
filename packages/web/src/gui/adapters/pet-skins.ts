import type { PetSkinFrame, PetSkinInfo, PetSkinState } from "@argonium/gui-sdk";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSlot } from "@/slots/hooks";
import { GuiError } from "../runtime/lifecycle";

const STATES: readonly PetSkinState[] = ["idle", "sleep", "working", "attention", "done", "error", "drag", "poke"];
const DATA_URL = /^data:image\/(png|gif|webp|svg\+xml)(;charset=[\w-]+)?(;base64)?,/i;
const MAX_URL = 8 * 1024 * 1024;
const MAX_TOTAL = 16 * 1024 * 1024;
const MAX_FRAMES = 512;

type Normalized = PetSkinInfo["states"][PetSkinState];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * Validate a "pet.skin" registration (D59). Images must be inline data URLs: a plugin cannot make the pet
 * fetch from the network, and the host never reads files for it.
 */
export function normalizePetSkin(item: unknown): Pick<PetSkinInfo, "size" | "states"> {
	if (!item || typeof item !== "object") throw new GuiError("invalid");
	const { size, states } = item as { size?: unknown; states?: unknown };
	if (!states || typeof states !== "object") throw new GuiError("invalid");
	let total = 0;
	const url = (value: unknown) => {
		if (typeof value !== "string" || value.length > MAX_URL || !DATA_URL.test(value)) throw new GuiError("invalid");
		total += value.length;
		if (total > MAX_TOTAL) throw new GuiError("invalid");
		return value;
	};
	const frame = (value: unknown): PetSkinFrame => {
		if (!value || typeof value !== "object") throw new GuiError("invalid");
		const { x, y, w, h, duration } = value as Record<string, unknown>;
		if (!finite(x) || !finite(y) || !finite(w) || !finite(h) || !finite(duration) || x < 0 || y < 0 || w < 1 || h < 1)
			throw new GuiError("invalid");
		return { x, y, w, h, duration: clamp(duration, 16, 10_000) };
	};
	const result: Partial<Record<PetSkinState, Normalized>> = {};
	for (const state of STATES) {
		const value = (states as Record<string, unknown>)[state];
		if (value === undefined) continue;
		if (typeof value === "string") {
			result[state] = { kind: "image", url: url(value) };
			continue;
		}
		if (!value || typeof value !== "object") throw new GuiError("invalid");
		const { sheet, frames, direction } = value as Record<string, unknown>;
		if (!Array.isArray(frames) || frames.length < 1 || frames.length > MAX_FRAMES) throw new GuiError("invalid");
		if (direction !== undefined && direction !== "forward" && direction !== "reverse" && direction !== "pingpong")
			throw new GuiError("invalid");
		result[state] = { kind: "sheet", url: url(sheet), frames: frames.map(frame), direction: direction ?? "forward" };
	}
	if (!result.idle) throw new GuiError("invalid");
	let box = { width: 128, height: 128 };
	if (size !== undefined) {
		const { width, height } = (size ?? {}) as Record<string, unknown>;
		if (!finite(width) || !finite(height)) throw new GuiError("invalid");
		box = { width: clamp(Math.round(width), 16, 512), height: clamp(Math.round(height), 16, 512) };
	}
	return { size: box, states: Object.freeze(result) };
}

/** Every registered skin, titles in the current language. */
export const petSkins = Object.freeze({
	useSkins(): readonly PetSkinInfo[] {
		const { t } = useTranslation();
		const entries = useSlot("pet.skin", "global");
		return useMemo(
			() =>
				entries.map((entry) => {
					let title = entry.id;
					try {
						title = entry.title(t);
					} catch {
						/* Keep the id. */
					}
					return Object.freeze({ id: entry.id, title, size: entry.size, states: entry.states });
				}),
			[entries, t],
		);
	},
});
