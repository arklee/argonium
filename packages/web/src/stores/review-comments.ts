import { create } from "zustand";

/**
 * Review comments on lines of the side panel's files and diffs, collected per session cwd and sent to the
 * agent together (decisions D42 phase two, docs/editor.md). In memory only, like the edit buffers.
 */

/** One row of a diff a comment was written on (DiffView's display format). */
export interface CommentedDiffRow {
	kind: "add" | "del" | "ctx";
	/** New-file line for add / ctx rows, old-file line for del rows. */
	line: number;
	text: string;
}

interface CommentBase {
	id: string;
	/** The session cwd whose panel holds it. */
	cwd: string;
	/** Backend path of the file (absolute where known); shown relative to `cwd` when inside it. */
	path: string;
	body: string;
}

export interface FileComment extends CommentBase {
	source: "file";
	/** The edit buffer it belongs to (editor-drafts key): its lines follow edits while the buffer lives. */
	draftKey: string;
	/** 1-based, inclusive. */
	startLine: number;
	endLine: number;
	/** The commented lines as last seen; refreshed from the buffer when sent. */
	snippet: string;
}

export interface DiffComment extends CommentBase {
	source: "diff";
	/** Identifies the diff it was written on (repo, file, which changes), to show it inline there. */
	diffKey: string;
	/** Position in the recorded tool diff, independent of current working-tree line numbers. */
	turn?: { key: string; step?: number; index: number };
	/** Which changes, for the agent: "unstaged changes", "commit 1a2b3c4". */
	label: string;
	rows: CommentedDiffRow[];
}

export type ReviewComment = FileComment | DiffComment;

interface ReviewCommentsState {
	comments: ReviewComment[];
	/** The comment whose text box is open; a new comment opens with an empty body. */
	editing?: string;
	/** In-progress text follows the editor between panes without being sent as a finished comment. */
	editingText?: string;
	/** Hide inline comment boxes in editors and diffs while keeping line markers and the tray. */
	collapsed: boolean;
}

export const useReviewComments = create<ReviewCommentsState>(() => ({ comments: [], collapsed: false }));

let counter = 0;

/** Add a comment with an empty body and open its text box. */
export function addComment(comment: Omit<FileComment, "id" | "body"> | Omit<DiffComment, "id" | "body">): string {
	counter += 1;
	const id = `c${Date.now().toString(36)}${counter}`;
	useReviewComments.setState((s) => ({
		// An empty comment still being written elsewhere is dropped: one open box at a time.
		comments: [
			...s.comments.filter((c) => c.body || c.id !== s.editing),
			{ ...comment, id, body: "" } as ReviewComment,
		],
		editing: id,
		editingText: undefined,
		collapsed: false,
	}));
	return id;
}

export function updateComment(id: string, patch: Partial<Pick<ReviewComment, "body">> & Partial<FileComment>): void {
	useReviewComments.setState((s) => ({
		comments: s.comments.map((c) => (c.id === id ? ({ ...c, ...patch } as ReviewComment) : c)),
	}));
}

export function removeComment(id: string): void {
	useReviewComments.setState((s) => ({
		comments: s.comments.filter((c) => c.id !== id),
		...(s.editing === id ? { editing: undefined, editingText: undefined } : {}),
	}));
}

export function setEditingComment(id: string | undefined): void {
	useReviewComments.setState((s) => {
		// Closing an empty box drops its comment.
		const closing = s.editing !== id ? s.comments.find((c) => c.id === s.editing && !c.body.trim()) : undefined;
		return {
			editing: id,
			editingText: s.editing === id ? s.editingText : undefined,
			...(id !== undefined ? { collapsed: false } : {}),
			comments: closing ? s.comments.filter((c) => c.id !== closing.id) : s.comments,
		};
	});
}

export function setCommentsCollapsed(collapsed: boolean): void {
	useReviewComments.setState({ collapsed });
}

export function toggleCommentsCollapsed(): void {
	useReviewComments.setState((s) => ({ collapsed: !s.collapsed }));
}

/** Drop the written comments of `cwd` (after they were sent, or on Clear). */
export function clearComments(cwd: string): void {
	useReviewComments.setState((s) => ({
		comments: s.comments.filter((c) => c.cwd !== cwd),
		...(s.comments.some((c) => c.id === s.editing && c.cwd === cwd)
			? { editing: undefined, editingText: undefined }
			: {}),
	}));
}

/** File comments follow their files when the file tree renames or moves them (see editor-drafts moveDrafts). */
export function moveComments(cwd: string, from: string, to: string, rekey: (path: string) => string): void {
	const under = (p: string) => p === from || p.startsWith(`${from}/`) || p.startsWith(`${from}\\`);
	useReviewComments.setState((s) => ({
		comments: s.comments.map((c) => {
			if (c.cwd !== cwd || c.source !== "file" || !under(c.path)) return c;
			const path = to + c.path.slice(from.length);
			return { ...c, path, draftKey: rekey(path) };
		}),
	}));
}
