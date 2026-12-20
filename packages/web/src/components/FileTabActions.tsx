import type { TFunction } from "i18next";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { basename } from "@/lib/format";
import { useApp } from "@/stores/app";
import {
	discardDraft,
	draftPrefix,
	getDraft,
	type SaveResult,
	saveDraft,
	useEditorDrafts,
} from "@/stores/editor-drafts";
import { fileWorkspace, type OpenFile, useFileWorkspace } from "@/stores/file-workspace";

function saveError(t: TFunction, result: Extract<SaveResult, { ok: false }>): string {
	if (result.reason === "offline") return t("editor.saveOffline");
	if (result.reason === "conflict") return t("editor.conflictNotSaved");
	if (result.reason === "deleted") return t("editor.deletedTitle");
	return t("editor.saveFailed", { error: result.message || t("chat.requestFailed") });
}

export async function saveWithFeedback(t: TFunction, key: string, options: { force?: boolean; file?: string } = {}) {
	const { connection, environment } = useApp.getState();
	const result = await saveDraft(key, { force: options.force });
	if (!result.ok && result.reason !== "stale" && getDraft(key)) {
		// A dropped socket rejects pending writes *and* changes connection before this continuation runs.
		const current = useApp.getState();
		if (
			environment?.id === current.environment?.id &&
			(connection === current.connection || result.reason === "offline")
		)
			toast.error(saveError(t, result), { description: options.file });
	}
	return result;
}

/** Reopening the same path reuses the tab key but changes its nonce; a rename changes the key. */
export function stillOpen(cwd: string, key: string, nonce: number) {
	return fileWorkspace(useFileWorkspace.getState(), cwd).files.some((tab) => tab.key === key && tab.nonce === nonce);
}

export function useFileTabActions(cwd: string) {
	const { t } = useTranslation();
	const connected = useApp((s) => s.connection?.status === "connected");
	const files = useFileWorkspace((s) => fileWorkspace(s, cwd).files);
	const setActiveFile = useFileWorkspace((s) => s.setActiveFile);
	const closeFile = useFileWorkspace((s) => s.closeFile);
	// Paths of this cwd's buffers with unsaved edits, as one string so the tab row re-renders only when it changes.
	const prefix = draftPrefix(cwd);
	const dirtyPaths = useEditorDrafts((s) => {
		return Object.entries(s.drafts)
			.filter(([key, draft]) => key.startsWith(prefix) && draft.dirty)
			.map(([, draft]) => draft.path)
			.join("\0");
	});
	const dirty = useMemo(() => new Set(dirtyPaths ? dirtyPaths.split("\0") : []), [dirtyPaths]);
	// Dirty tabs waiting for "save / discard / cancel", one dialog at a time (Close All can queue several).
	const [closingQueue, setClosingQueue] = useState<OpenFile[]>([]);
	const closing = closingQueue[0];
	const nextClosing = () => setClosingQueue((queue) => queue.slice(1));
	const cancelClosing = () => setClosingQueue([]);
	const [closingBusy, setClosingBusy] = useState(false);
	const requestClose = (targets: OpenFile[]) => {
		const closingKeys = new Set(targets.map((x) => x.key));
		const remaining = files.filter((f) => !closingKeys.has(f.key));
		const asked = new Set<string>();
		const ask: OpenFile[] = [];
		for (const x of targets) {
			// A dirty file still open in a tab that stays needs no prompt: its buffer lives on there.
			const resolved = x.resolved;
			if (resolved && dirty.has(resolved) && !remaining.some((f) => f.resolved === resolved)) {
				if (!asked.has(resolved)) {
					asked.add(resolved);
					ask.push(x);
					continue;
				}
			}
			closeFile(cwd, x.key);
		}
		if (ask.length) setClosingQueue((queue) => [...queue, ...ask.filter((x) => !queue.some((q) => q.key === x.key))]);
	};

	const closeWith = async (action: "save" | "discard") => {
		if (!closing?.resolved) return;
		if (!stillOpen(cwd, closing.key, closing.nonce)) return cancelClosing();
		const key = prefix + closing.resolved;
		if (action === "save") {
			setClosingBusy(true);
			const { connection } = useApp.getState();
			const result = await saveWithFeedback(t, key);
			setClosingBusy(false);
			if (connection !== useApp.getState().connection || !stillOpen(cwd, closing.key, closing.nonce))
				return cancelClosing();
			if (!result.ok) {
				cancelClosing();
				setActiveFile(cwd, closing.key);
				return;
			}
			if (getDraft(key)?.dirty) return cancelClosing();
		} else discardDraft(key);
		closeFile(cwd, closing.key);
		nextClosing();
	};

	const saveAll = () => {
		for (const path of dirty) {
			const key = prefix + path;
			if (getDraft(key)?.saving) continue;
			void saveWithFeedback(t, key, { file: basename(path) });
		}
	};

	const dialog = (
		<Dialog open={!!closing} onOpenChange={(open) => !open && !closingBusy && cancelClosing()}>
			<DialogContent showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>{t("editor.closeDirtyTitle", { file: closing ? basename(closing.target) : "" })}</DialogTitle>
					<DialogDescription>{t("editor.closeDirtyDesc")}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={cancelClosing} disabled={closingBusy}>
						{t("common.cancel")}
					</Button>
					<Button variant="outline" onClick={() => void closeWith("discard")} disabled={closingBusy}>
						{t("editor.dontSave")}
					</Button>
					<Button onClick={() => void closeWith("save")} disabled={closingBusy || !connected}>
						{t("editor.save")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
	return { files, connected, dirty, requestClose, saveAll, dialog, closeFile, setActiveFile };
}
