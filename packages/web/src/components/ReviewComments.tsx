import { Eye, EyeOff, MessageSquare, Pencil, Send, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { onComposerReady, useComposerTarget } from "@/lib/composer-insert";
import { commentLines, linesText } from "@/lib/editor-comments";
import { diffLineRange, formatReviewComments, pathForAgent } from "@/lib/review-format";
import { commentLocation } from "@/lib/review-history";
import { cn } from "@/lib/utils";
import { loadHistory, useApp } from "@/stores/app";
import { getDraft, getEditorState } from "@/stores/editor-drafts";
import {
	clearComments,
	type FileComment,
	type ReviewComment,
	removeComment,
	setCommentsCollapsed,
	setEditingComment,
	toggleCommentsCollapsed,
	updateComment,
	useReviewComments,
} from "@/stores/review-comments";
import { useSidePanel } from "@/stores/side-panel";
import { workspaceScope } from "@/stores/workspace";

/**
 * One review comment, inline under the lines it is about (decisions D42 phase two): a text box while it is
 * being written or edited, its text otherwise.
 */
export function CommentBox({ id, onLayout }: { id: string; onLayout?: () => void }) {
	const { t } = useTranslation();
	const comment = useReviewComments((s) => s.comments.find((c) => c.id === id));
	const editing = useReviewComments((s) => s.editing === id);
	const text = useReviewComments((s) => (s.editing === id ? (s.editingText ?? comment?.body ?? "") : ""));
	const input = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		if (!editing || useReviewComments.getState().editingText !== undefined) return;
		const frame = requestAnimationFrame(() => {
			input.current?.focus();
			input.current?.setSelectionRange(input.current.value.length, input.current.value.length);
		});
		return () => cancelAnimationFrame(frame);
	}, [editing]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the height changes with these
	useLayoutEffect(() => {
		onLayout?.();
	}, [editing, text, comment?.body, onLayout]);

	if (!comment) return null;

	const submit = () => {
		const body = text.trim();
		if (!body) {
			removeComment(id);
			return;
		}
		updateComment(id, { body });
		setEditingComment(undefined);
	};
	const cancel = () => {
		if (!comment.body) removeComment(id);
		else setEditingComment(undefined);
	};

	const lineLabel =
		comment.source === "file"
			? comment.startLine === comment.endLine
				? `L${comment.startLine}`
				: `L${comment.startLine}–${comment.endLine}`
			: (() => {
					const { first, last } = diffLineRange(comment.rows);
					return first === last ? `L${first}` : `L${first}–${last}`;
				})();
	if (editing) {
		return (
			<div className="overflow-hidden rounded-lg border border-border/80 bg-card shadow-sm transition-colors focus-within:border-ring/60">
				<textarea
					ref={input}
					value={text}
					rows={2}
					placeholder={t("review.placeholder")}
					aria-label={t("review.placeholder")}
					className="block field-sizing-content max-h-40 min-h-[2.75rem] w-full resize-none bg-transparent px-3 pt-2.5 pb-2 text-sm leading-5 text-foreground outline-none placeholder:text-muted-foreground/70"
					onChange={(e) => useReviewComments.setState({ editingText: e.target.value })}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing) return;
						if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							submit();
						} else if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							cancel();
						}
					}}
				/>
				<div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/30 px-2.5 py-1.5">
					<span className="flex items-center gap-2 text-2xs text-muted-foreground">
						<span className="font-mono">{lineLabel}</span>
						<span>{navigator.platform.startsWith("Mac") ? "⌘↵" : "Ctrl+↵"}</span>
					</span>
					<div className="flex items-center gap-1.5">
						<Button size="xs" variant="ghost" onClick={cancel}>
							{t("common.cancel")}
						</Button>
						<Button size="xs" onClick={submit} disabled={!text.trim()}>
							{comment.body ? t("review.update") : t("review.add")}
						</Button>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="group/comment flex items-start gap-2 rounded-lg border border-border/70 border-l-2 border-l-primary/70 bg-card/90 px-3 py-2 shadow-2xs">
			<MessageSquare className="mt-0.5 size-3.5 shrink-0 text-primary/80" />
			<div className="min-w-0 flex-1">
				<span className="font-mono text-2xs text-muted-foreground">{lineLabel}</span>
				<p className="text-sm leading-5 break-words whitespace-pre-wrap">{comment.body}</p>
			</div>
			<div className="flex shrink-0 gap-0.5 opacity-65 group-focus-within/comment:opacity-100 group-hover/comment:opacity-100">
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("review.edit")}
					title={t("review.edit")}
					onClick={() => setEditingComment(id)}
				>
					<Pencil />
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("review.delete")}
					title={t("review.delete")}
					onClick={() => removeComment(id)}
				>
					<Trash2 />
				</Button>
			</div>
		</div>
	);
}

/** Render a comment box into a CodeMirror block widget (a separate React root). */
export function renderCommentWidget(dom: HTMLElement, id: string, remeasure: () => void): () => void {
	const root = createRoot(dom);
	root.render(<CommentBox id={id} onLayout={remeasure} />);
	// CodeMirror may destroy widgets while React renders the panel: unmount outside that render.
	return () => queueMicrotask(() => root.unmount());
}

/** A file comment's lines and text as its buffer has them now, when the buffer is open. */
function currentLines(comment: FileComment) {
	const unsaved = getDraft(comment.draftKey)?.dirty;
	const state = getEditorState(comment.draftKey);
	if (!state)
		return unsaved
			? { startLine: comment.startLine, endLine: comment.endLine, snippet: comment.snippet, unsaved }
			: undefined;
	const lines = commentLines(state).find((l) => l.id === comment.id);
	if (!lines)
		return unsaved
			? { startLine: comment.startLine, endLine: comment.endLine, snippet: comment.snippet, unsaved }
			: undefined;
	return { ...lines, snippet: linesText(state, lines.startLine, lines.endLine), unsaved };
}

function location(cwd: string, comment: ReviewComment): string {
	const path = pathForAgent(cwd, comment.path);
	if (comment.source === "file") {
		const lines = currentLines(comment) ?? comment;
		return lines.startLine === lines.endLine
			? `${path}:${lines.startLine}`
			: `${path}:${lines.startLine}-${lines.endLine}`;
	}
	const { first, last } = diffLineRange(comment.rows);
	return `${path}:${first === last ? first : `${first}-${last}`}`;
}

/**
 * The comments of `cwd` waiting to be sent, at the bottom of the side panel: a count that lists them,
 * Clear, and Send to chat, which puts them all in the composer as one message draft.
 */
export function ReviewCommentsTray({ cwd }: { cwd: string }) {
	const { t } = useTranslation();
	const files = useFileNavigation(cwd);
	const target = useComposerTarget(cwd);
	const all = useReviewComments((s) => s.comments);
	const collapsed = useReviewComments((s) => s.collapsed);
	const comments = useMemo(() => all.filter((c) => c.cwd === cwd && c.body.trim()), [all, cwd]);
	const [listOpen, setListOpen] = useState(false);
	if (comments.length === 0) return null;

	const send = () => {
		const text = formatReviewComments(
			cwd,
			comments,
			{
				header: t("review.messageHeader"),
				removedLines: (range) => t("review.removedLines", { range }),
				unsavedEdits: t("review.unsavedEdits"),
			},
			currentLines,
		);
		if (!target || target.signal.aborted) {
			toast.error(t("review.noComposer"));
			return;
		}
		useSidePanel.getState().returnToChat(target.sessionId, cwd);
		onComposerReady(target, (composer) => {
			const state = useReviewComments.getState();
			// Never consume a comment twice, or remove edits made while the editor was mounting.
			if (!comments.every((comment) => state.comments.includes(comment))) {
				toast(t("review.changed"));
				return;
			}
			if (!composer?.insert(`${text}\n\n`)) {
				toast.error(t("review.noComposer"));
				return;
			}
			for (const comment of comments) removeComment(comment.id);
			setListOpen(false);
		});
	};

	const clear = () => {
		const scope = workspaceScope(useApp.getState());
		const removed = useReviewComments.getState().comments.filter((c) => c.cwd === cwd && c.body.trim());
		clearComments(cwd);
		toast(t("review.cleared", { count: removed.length }), {
			action: {
				label: t("common.undo"),
				onClick: () => {
					if (scope === workspaceScope(useApp.getState()))
						useReviewComments.setState((s) => ({ comments: [...s.comments, ...removed] }));
				},
			},
		});
	};

	return (
		<div className="flex h-10 shrink-0 items-center gap-1 border-t bg-muted/30 px-2">
			<Popover open={listOpen} onOpenChange={setListOpen}>
				<PopoverTrigger asChild>
					<Button variant="ghost" size="xs" className="gap-1.5">
						<MessageSquare />
						{t("review.count", { count: comments.length })}
					</Button>
				</PopoverTrigger>
				<PopoverContent
					side="top"
					align="start"
					className="max-h-80 w-80 overflow-auto p-1"
					// Esc closes the list, not the side panel too (React events bubble out of the portal).
					onKeyDown={(e) => {
						if (e.key === "Escape") e.stopPropagation();
					}}
				>
					<ul className="flex flex-col">
						{comments.map((comment) => (
							<li key={comment.id} className="group/item flex items-start gap-1 rounded-md hover:bg-muted">
								<button
									type="button"
									disabled={!files || (comment.source === "diff" && !comment.turn)}
									className="min-w-0 flex-1 px-2 py-1.5 text-left disabled:cursor-default"
									onClick={async () => {
										const { activeSessionId: id, sessionStates } = useApp.getState();
										if (
											comment.source === "diff" &&
											id &&
											sessionStates[id]?.history &&
											!commentLocation(cwd, comment)
										) {
											await loadHistory(id, true).catch(() => false);
											if (useApp.getState().activeSessionId !== id) return;
										}
										const target =
											comment.source === "file"
												? { path: comment.path, commentId: comment.id }
												: commentLocation(cwd, comment);
										if (!target) {
											toast(t("review.turnUnavailable"));
											return;
										}
										if (files?.open(target)) {
											setCommentsCollapsed(false);
											setListOpen(false);
										}
									}}
								>
									<div className="truncate font-mono text-xs text-muted-foreground">
										{location(cwd, comment)}
										{comment.source === "diff" && ` · ${comment.label}`}
									</div>
									<div className="line-clamp-2 text-sm break-words">{comment.body}</div>
								</button>
								<Button
									variant="ghost"
									size="icon-xs"
									className={cn("mt-1 mr-1 opacity-60 group-hover/item:opacity-100 focus-visible:opacity-100")}
									aria-label={t("review.delete")}
									title={t("review.delete")}
									onClick={() => removeComment(comment.id)}
								>
									<Trash2 />
								</Button>
							</li>
						))}
					</ul>
				</PopoverContent>
			</Popover>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-pressed={collapsed}
				aria-label={t(collapsed ? "review.showInline" : "review.hideInline")}
				title={t(collapsed ? "review.showInline" : "review.hideInline")}
				onClick={toggleCommentsCollapsed}
			>
				{collapsed ? <Eye /> : <EyeOff />}
			</Button>
			<div className="flex-1" />
			<Button variant="ghost" size="xs" onClick={clear}>
				{t("review.clear")}
			</Button>
			<Button size="xs" onClick={send} title={t("review.sendHint")}>
				<Send />
				{t("review.send")}
			</Button>
		</div>
	);
}
