type Size = { width: number; height: number };

// D59 host cap. Keep the pet the same size when the panel opens so it stays under the pointer.
const frame = { width: 480, height: 560 };
const panelReserve = 240;
export function petLayout(size: Size, scale: number, viewport?: Size) {
	const width = Math.min(frame.width, viewport?.width ?? Infinity);
	const height = Math.min(frame.height, viewport?.height ?? Infinity);
	const reserve = Math.min(panelReserve, Math.floor(height * 0.6));
	const factor = Math.min(
		scale,
		Math.max(1, width - 24) / size.width,
		Math.max(1, height - reserve - 16) / size.height,
	);
	const box = {
		width: Math.max(1, Math.round(size.width * factor)),
		height: Math.max(1, Math.round(size.height * factor)),
	};
	const collapsed = { width: Math.min(width, Math.max(box.width + 24, 80)), height: box.height + 8 };
	return { box, collapsed, maxWidth: width, aboveHeight: height - collapsed.height - 8 };
}
