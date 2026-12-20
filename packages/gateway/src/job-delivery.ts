import {
	type Conversation,
	type ConversationId,
	InboxDoc,
	type InboxItem,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-durable";
import type { JobInfo } from "./exec/jobs.ts";
import { isShellNotice, JOB_ENTRY } from "./project.ts";

// IDs and text blocks are paired by position. Never parse IDs out of command output.
function batch(item: InboxItem) {
	if (!item.entry || !isShellNotice(item.entry)) return;
	const data = item.entry.data as { jobIds?: string[]; calls?: Record<string, string> };
	const ids = data.jobIds;
	const blocks =
		item.mode === "write" ? (item.entry.model as { content?: unknown }[] | undefined)?.[0]?.content : item.content;
	if (!Array.isArray(ids) || !Array.isArray(blocks) || ids.length !== blocks.length) return;
	return { ids, blocks, data };
}

function receipt(tx: Tx, conversation: ConversationId, id: string, text: string, callId?: string) {
	return tx.appendEntry(conversation, {
		kind: JOB_ENTRY,
		data: { jobId: id, ...(callId && { callId }), receipt: text, timestamp: Date.now() },
	});
}

/** Only explicit notifications may enqueue an input. Durable can start a fresh run for
 * an input queued even just before the final boundary; a write never requests one. */
export async function admitJob(tx: Tx, conversation: Conversation, job: JobInfo, text: string, displayOnly: boolean) {
	const { id, callId } = job;
	const { run, tools } = await tx.doc(LiveDoc, conversation.id);
	const local = job.completion === "steer";
	// During streaming we cannot know whether there will be another tool round.
	// Only an open tool round guarantees the write has a consumer before the final answer.
	const joining = tools?.length && !run?.afterRun && job.submission !== undefined && run?.inputs[0] === job.submission;
	if (displayOnly || (local && !joining)) {
		// Do not inject old output into a different question or consume its job_output cursor.
		await receipt(tx, conversation.id, id, text, callId);
		return false;
	}
	if (run) {
		const { items } = await tx.doc(InboxDoc, conversation.id);
		for (const item of items) {
			if (item.mode !== (local ? "write" : "steer")) continue;
			const pending = batch(item);
			if (!pending) continue;
			pending.ids.push(id);
			if (callId) {
				pending.data.calls ??= {};
				pending.data.calls[id] = callId;
			}
			pending.blocks.push({ type: "text", text: `\n\n${text}` });
			return true;
		}
	}
	const entry = { kind: JOB_ENTRY, data: { shell: true, jobIds: [id], calls: callId ? { [id]: callId } : {} } };
	const content = [{ type: "text" as const, text }];
	if (local) {
		await conversation.admit(tx, {
			type: "write",
			entry: { ...entry, model: [{ role: "user", content, timestamp: Date.now() }] },
		});
	} else {
		await conversation.admit(tx, { type: "input", whenBusy: "steer", content, entry });
	}
	return true;
}

/** Compete with the inbox boundary in one commit. A placed notice belongs to history and cannot be reclaimed. */
export async function withdrawJob(tx: Tx, conversation: ConversationId, id: string) {
	const { items } = await tx.doc(InboxDoc, conversation);
	for (const [index, item] of items.entries()) {
		const pending = batch(item);
		if (!pending) continue;
		const { ids, blocks, data } = pending;
		const at = ids.indexOf(id);
		if (at < 0) continue;
		if (ids.length === 1) {
			tx.settleSubmission(item.id, { status: "unanswered", reason: "collected" });
			items.splice(index, 1);
		} else {
			ids.splice(at, 1);
			delete data.calls?.[id];
			blocks.splice(at, 1);
			const first = blocks[0];
			if (at === 0 && first?.type === "text") first.text = first.text.trimStart();
		}
		return true;
	}
	return false;
}

/** Replace queued reports with UI-only receipts atomically. A stop must not feed them to the next question. */
export async function drainShellSteers(tx: Tx, conversation: ConversationId) {
	const { items } = await tx.doc(InboxDoc, conversation);
	const drained: string[] = [];
	for (let index = 0; index < items.length; index++) {
		const item = items[index]!;
		const pending = batch(item);
		if (!pending) continue;
		for (const [at, block] of pending.blocks.entries()) {
			if (block.type !== "text") continue;
			const id = pending.ids[at]!;
			await receipt(tx, conversation, id, block.text.trimStart(), pending.data.calls?.[id]);
			drained.push(id);
		}
		tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" });
		items.splice(index--, 1);
	}
	return drained;
}
