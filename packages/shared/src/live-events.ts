import type { LiveVoiceFrame } from "./protocol.ts";

/** Keep the same transcript and delegation semantics on either WebRTC endpoint. */
export function parseLiveEvent(data: string): LiveVoiceFrame | undefined {
	const e = JSON.parse(data);
	if (e.type === "error") throw new Error("Voice session error");
	const item = e.item;
	if (typeof item?.text === "string" && (e.type === "input_transcript.added" || e.type === "output_transcript.added")) {
		return {
			kind: "caption",
			speaker: e.type === "input_transcript.added" ? "user" : "assistant",
			text: item.text,
			append: true,
		};
	}
	if (
		e.type === "delegation.created" &&
		item?.type === "delegation" &&
		item.target === "client" &&
		typeof item.id === "string" &&
		Array.isArray(item.content)
	) {
		const text = item.content
			.flatMap((part: { type: string; text?: string }) =>
				part.type === "input_text" && typeof part.text === "string" ? [part.text] : [],
			)
			.join("");
		return { kind: "task", id: item.id, text };
	}
}

export function liveReply(id: string, text: string) {
	return JSON.stringify({
		type: "delegation.context.append",
		delegation_item_id: id,
		channel: "speakable",
		content: [{ type: "input_text", text }],
	});
}
