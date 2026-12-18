import { Undo2 } from "lucide-react";
import { useState } from "react";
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
import { resolveFilePaths } from "@/lib/file-links";
import type { TurnChange } from "@/lib/transcript/build";
import { getClient, useApp } from "@/stores/app";
import { useEditorDrafts } from "@/stores/editor-drafts";
import { useCanWorkIn } from "@/stores/users";

export function UndoEdits({ sessionId, cwd, edits }: { sessionId: string; cwd: string; edits: readonly TurnChange[] }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const mayWork = useCanWorkIn(cwd);
	const available = useApp(
		(s) =>
			s.activeSessionId === sessionId &&
			s.connection?.status === "connected" &&
			s.connection.capabilities.includes("sessions.undoEdits") &&
			!s.sessionStates[sessionId]?.readOnly,
	);
	const busy = useApp((s) => s.sessionStates[sessionId]?.status !== "idle" || !!s.syncingSessions[sessionId]);
	if (!available || !mayWork) return null;
	async function undo() {
		const app = useApp.getState();
		if (saving || app.activeSessionId !== sessionId || app.sessionStates[sessionId]?.status !== "idle") return;
		const paths = new Set(edits.map((e) => resolveFilePaths(e.path, cwd).absolutePath));
		if (Object.values(useEditorDrafts.getState().drafts).some((d) => (d.dirty || d.saving) && paths.has(d.path))) {
			toast.error(t("chat.undoUnsaved"));
			return;
		}
		setSaving(true);
		try {
			const result = await getClient().request("sessions.undoEdits", {
				sessionId,
				editIds: edits.flatMap((e) => e.editIds ?? []),
			});
			if (result.restored.length) toast.success(t("chat.undoSuccess", { count: result.restored.length }));
			if (result.skipped.length) toast.warning(t("chat.undoSkipped", { paths: result.skipped.join(", ") }));
		} catch {
			toast.error(t("chat.undoUnavailable"));
		} finally {
			setOpen(false);
			setSaving(false);
		}
	}
	return (
		<>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				disabled={busy || saving}
				onClick={() => setOpen(true)}
				title={t("chat.undoEditsTitle")}
				className="text-muted-foreground"
			>
				<Undo2 />
				{t("common.undo")}
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{t("chat.undoEditsTitle")}</DialogTitle>
						<DialogDescription>{t("chat.undoEditsBody")}</DialogDescription>
					</DialogHeader>
					<ul className="max-h-48 overflow-y-auto rounded-lg bg-muted/50 px-3 py-2 font-mono text-xs">
						{edits.map((e) => (
							<li key={e.path} className="break-all py-0.5">
								{resolveFilePaths(e.path, cwd).relativePath}
							</li>
						))}
					</ul>
					<DialogFooter>
						<Button variant="outline" onClick={() => setOpen(false)}>
							{t("common.cancel")}
						</Button>
						<Button disabled={saving || busy} onClick={() => void undo()}>
							{t("common.undo")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
