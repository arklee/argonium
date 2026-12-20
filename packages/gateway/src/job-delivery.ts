import { type Conversation, type ConversationId, InboxDoc, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import { isShellNotice, JOB_ENTRY } from "./project.ts";

// IDs and text blocks are paired by position. Never interpret command output as a job ID.
function jobIds(entry?: { kind: string; data?: unknown }) {
	if (!entry || !isShellNotice(entry)) return;
	const ids = (entry.data as { jobIds?: string[] }).jobIds;
	return Array.isArray(ids) ? ids : undefined;
}

/** One steer per pending batch, not a follow-up after the answer for every command. */
export async function admitJob(tx: Tx, conversation: Conversation, id: string, text: string) {
	if ((await tx.doc(LiveDoc, conversation.id)).run) {
		const { items } = await tx.doc(InboxDoc, conversation.id);
		for (const item of items) {
			if (item.mode !== "steer" || !Array.isArray(item.content)) continue;
			const ids = jobIds(item.entry);
			if (!ids || ids.length !== item.content.length) continue;
			ids.push(id);
			item.content.push({ type: "text", text: `\n\n${text}` });
			return;
		}
	}
	await conversation.admit(tx, {
		type: "input",
		whenBusy: "steer",
		onAbort: "keep",
		content: [{ type: "text", text }],
		entry: { kind: JOB_ENTRY, data: { shell: true, jobIds: [id] } },
	});
}

/** Compete with the inbox boundary in one commit. A placed notice belongs to history and cannot be reclaimed. */
export async function withdrawJob(tx: Tx, conversation: ConversationId, id: string) {
	const { items } = await tx.doc(InboxDoc, conversation);
	for (const [index, item] of items.entries()) {
		if (item.mode !== "steer" || !Array.isArray(item.content)) continue;
		const ids = jobIds(item.entry);
		if (!ids || ids.length !== item.content.length) continue;
		const at = ids.indexOf(id);
		if (at < 0) continue;
		if (ids.length === 1) {
			tx.settleSubmission(item.id, { status: "unanswered", reason: "collected" });
			items.splice(index, 1);
		} else {
			ids.splice(at, 1);
			item.content.splice(at, 1);
			const first = item.content[0];
			if (at === 0 && first?.type === "text") first.text = first.text.trimStart();
		}
		return true;
	}
	return false;
}
