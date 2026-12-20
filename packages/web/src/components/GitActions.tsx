import type { AgentClient, GitStatus, MethodParams } from "@argonium/shared";
import { GitCommitHorizontal, Minus, Plus } from "lucide-react";
import { useRef, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { useApp } from "@/stores/app";
import { useGitWorkspace } from "@/stores/git-workspace";
import { workspaceScope } from "@/stores/workspace";

type Write = MethodParams<"git.write">;
type Review = { request: Write; branch: string; paths: string[]; partial: boolean };
interface Actions {
	busy: boolean;
	update(action: "stage" | "unstage", paths: string[]): void;
	commit(message: string): void;
}

export function gitWriteAvailable(status: GitStatus) {
	return (
		!!status.revision &&
		!!status.branch &&
		!status.operation &&
		!status.truncated &&
		!status.files.some((f) => f.conflicted || f.submodule)
	);
}

const draftKey = (root: string, branch: string) => JSON.stringify([root, branch]);

/** Direct, user-initiated requests only. Never queue a write in the read refresh scheduler. */
export function useGitWrites(cwd: string, client: AgentClient, refresh: (root: string) => void) {
	const { t } = useTranslation();
	const sessionId = useApp((s) => {
		const id = s.activeSessionId;
		const session = id && s.sessionStates[id];
		if (!session || session.cwd !== cwd || session.readOnly || session.folderless || s.syncingSessions[id]) return;
		if (session.projectTrust?.status === "untrusted" || session.projectTrust?.status === "undecided") return;
		if (s.connection?.status === "connected" && s.connection.capabilities.includes("git.write")) return id;
	});
	const [review, setReview] = useState<Review>();
	const [busy, setBusy] = useState(false);
	const pending = useRef(false);
	const acknowledged = useRef(new Set<string>());

	async function send({ request, branch }: Review) {
		const app = useApp.getState();
		if (
			pending.current ||
			request.sessionId !== sessionId ||
			sessionId !== app.activeSessionId ||
			client.connection !== app.connection ||
			client.connection.status !== "connected"
		)
			return;
		const scope = workspaceScope(app);
		pending.current = true;
		setBusy(true);
		setReview(undefined);
		try {
			const result = await client.request("git.write", request);
			acknowledged.current.add(request.repoRoot);
			if (request.action === "commit") {
				const drafts = useGitWorkspace.getState();
				const key = draftKey(request.repoRoot, branch);
				if (workspaceScope(useApp.getState()) === scope && drafts.byCwd[cwd]?.commitDrafts?.[key] === request.message)
					drafts.setCommitDraft(cwd, key, "");
				toast.success(t("git.committed", { branch, hash: result.head?.slice(0, 7) ?? "" }));
			}
		} catch (error) {
			toast.error(t("git.writeFailed", { branch }), {
				description: error instanceof Error ? error.message : String(error),
			});
		} finally {
			pending.current = false;
			setBusy(false);
			refresh(request.repoRoot);
		}
	}

	function actions(status: GitStatus): Actions | undefined {
		const { root: repoRoot, branch, revision } = status;
		if (!sessionId || !branch || !revision || !gitWriteAvailable(status)) return;
		const base = { sessionId, repoRoot, revision };
		return {
			busy,
			update(action: "stage" | "unstage", paths: string[]) {
				const partial = status.files.some((f) => f.staged && f.unstaged && paths.includes(f.path));
				const next = { request: { ...base, action, paths }, branch, paths, partial };
				if (partial || paths.length > 1 || !acknowledged.current.has(repoRoot)) setReview(next);
				else void send(next);
			},
			commit(message: string) {
				const paths = status.files.filter((f) => f.staged).map((f) => f.path);
				setReview({ request: { ...base, action: "commit", message }, branch, paths, partial: false });
			},
		};
	}

	const label = review && t(`git.${review.request.action}`);
	const dialog = review && sessionId && (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) setReview(undefined);
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle className="break-all">
						{label} · {review.branch}
					</DialogTitle>
					<DialogDescription className="break-all">{review.request.repoRoot}</DialogDescription>
				</DialogHeader>
				<div className="max-h-[45vh] min-w-0 space-y-2 overflow-auto">
					{review.request.action === "commit" && (
						<>
							<p className="whitespace-pre-wrap break-words font-medium">{review.request.message}</p>
							<p className="text-muted-foreground">{t("git.indexOnly")}</p>
						</>
					)}
					{review.partial && <p className="text-amber-700 dark:text-amber-300">{t("git.partial")}</p>}
					<ul className="rounded-lg bg-muted p-2 font-mono text-xs">
						{review.paths.map((path) => (
							<li className="whitespace-pre-wrap break-all" key={path}>
								{path}
							</li>
						))}
					</ul>
				</div>
				<p className="text-xs text-muted-foreground">{t("git.hooks")}</p>
				<DialogFooter>
					<Button variant="outline" onClick={() => setReview(undefined)}>
						{t("common.cancel")}
					</Button>
					<Button onClick={() => void send(review)}>
						{label} · {review.paths.length}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
	return { actions, dialog, enabled: !!sessionId };
}

export function StageButton({
	actions,
	staged,
	paths,
	group,
}: {
	actions: Actions;
	staged: boolean;
	paths: string[];
	group?: boolean;
}) {
	const { t } = useTranslation();
	const label = t(staged ? "git.unstage" : "git.stage");
	return (
		<Button
			variant="ghost"
			size={group ? "xs" : "icon-sm"}
			disabled={actions.busy}
			className="text-muted-foreground hover:text-foreground"
			title={label}
			aria-label={group ? undefined : `${label}: ${paths[0]}`}
			onClick={() => actions.update(staged ? "unstage" : "stage", paths)}
		>
			{group ? t(staged ? "git.unstageAll" : "git.stageAll") : staged ? <Minus /> : <Plus />}
		</Button>
	);
}

export function CommitDock({ cwd, status, actions }: { cwd: string; status: GitStatus; actions: Actions }) {
	const { t } = useTranslation();
	const key = draftKey(status.root, status.branch!);
	const draft = useGitWorkspace((s) => s.byCwd[cwd]?.commitDrafts?.[key] ?? "");
	const setDraft = useGitWorkspace((s) => s.setCommitDraft);
	const count = status.files.filter((f) => f.staged).length;
	return (
		<div className="shrink-0 space-y-2 border-t p-3">
			<Textarea
				className="max-h-32 min-h-10 resize-y text-sm"
				rows={2}
				aria-label={t("git.message")}
				placeholder={t("git.message")}
				value={draft}
				disabled={actions.busy}
				onChange={(event) => setDraft(cwd, key, event.target.value)}
			/>
			<Button
				className="w-full"
				disabled={actions.busy || !count || !draft.trim()}
				onClick={() => actions.commit(draft)}
			>
				<GitCommitHorizontal />
				{count ? `${t("git.commit")} · ${count}` : t("git.stageFirst")}
			</Button>
		</div>
	);
}
