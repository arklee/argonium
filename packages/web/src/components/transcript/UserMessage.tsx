import type { BranchPoint } from "@argonium/shared";
import { ChevronLeft, ChevronRight, GitFork, LocateFixed } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FileTag } from "@/components/Attachments";
import { SessionImages } from "@/components/Images";
import { CopyButton, IconAction, MessageEditor, Pencil } from "@/components/MessageActions";
import { extractLeadingFileRefs } from "@/lib/file-attachments";
import type { TranscriptActions } from "@/lib/transcript/actions";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import type { UserItem } from "@/lib/transcript/types";
import { useUserName } from "@/stores/users";

export function UserMessage({
	item,
	canEdit,
	branch,
	cwd,
	actions,
}: {
	branch?: BranchPoint;
	item: UserItem;
	canEdit: boolean;
	cwd?: string;
	actions?: TranscriptActions;
}) {
	const { t } = useTranslation();
	const sessionId = useTranscriptSessionId();
	const [editing, setEditing] = useState(false);
	const author = useUserName(item.author);
	if (editing) {
		return (
			<div className="flex justify-end">
				<MessageEditor
					initial={item.text}
					onCancel={() => setEditing(false)}
					onSubmit={async (text) => {
						// MessageEditor preserves the draft on a failed submit, including during a reconnect.
						if (!(await actions?.edit(item.id, text))) throw new Error("Transcript is no longer editable");
						setEditing(false);
					}}
				/>
			</div>
		);
	}
	const { refs, body } = sessionId ? extractLeadingFileRefs(item.text) : { refs: [], body: item.text };
	return (
		<div className="group flex flex-col items-end">
			{author && <div className="mb-1 px-1 text-xs text-muted-foreground">{author}</div>}
			{item.imageCount > 0 && sessionId && (
				<SessionImages
					sessionId={sessionId}
					itemId={item.id}
					count={item.imageCount}
					className="mb-1.5 max-w-[85%] justify-end"
				/>
			)}
			{refs.length > 0 && (
				<div className="mb-1.5 flex max-w-[85%] flex-wrap justify-end gap-1.5">
					{refs.map((ref, i) => (
						<FileTag
							// biome-ignore lint/suspicious/noArrayIndexKey: parsed header refs are positional and immutable per message
							key={`${ref.ref}-${i}`}
							name={ref.name}
							title={ref.ref}
							openTarget={ref.isDir ? undefined : ref.ref}
							relativeTo={cwd}
							isDir={ref.isDir}
						/>
					))}
				</div>
			)}
			{body && (
				<div className="conversation-text max-w-[88%] select-text rounded-2xl rounded-br-md bg-sidebar-accent/75 px-[18px] py-2.5 whitespace-pre-wrap wrap-anywhere">
					{body}
				</div>
			)}
			<div className="mt-1 flex items-center gap-1">
				{branch && actions && (
					<div className="flex items-center text-xs tabular-nums text-muted-foreground">
						<IconAction
							title={t("chat.previousBranch")}
							icon={ChevronLeft}
							disabled={!canEdit || branch.index === 0}
							onClick={() => actions.switchBranch(item.id, -1)}
						/>
						{branch.index + 1} / {branch.count}
						<IconAction
							title={t("chat.nextBranch")}
							icon={ChevronRight}
							disabled={!canEdit || branch.index + 1 >= branch.count}
							onClick={() => actions.switchBranch(item.id, 1)}
						/>
					</div>
				)}
				<div className="flex gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
					<CopyButton text={item.text} />
					{actions?.locate && item.id !== "sending" && (
						<IconAction
							title={t("chat.locateInTree")}
							icon={LocateFixed}
							onClick={() => actions.locate?.(item.entryId ?? item.id)}
						/>
					)}
					{actions && item.id !== "sending" && (
						<>
							<IconAction title={t("chat.fork")} icon={GitFork} onClick={() => actions.fork(item.id)} />
							<IconAction
								title={canEdit ? t("chat.editAndResend") : t("chat.waitForTurn")}
								icon={Pencil}
								disabled={!canEdit}
								onClick={() => setEditing(true)}
							/>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
