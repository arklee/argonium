import type { MethodResult, SessionSummary } from "@argonium/shared";
import { Ellipsis } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { displayPath, formatBytes, sessionTitle } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";

export function SessionNameInput({
	session,
	initialName,
	className,
	close,
}: {
	session?: SessionSummary;
	initialName?: string;
	className?: string;
	close: () => void;
}) {
	const { t } = useTranslation();
	const original = (initialName ?? (session ? session.name || sessionTitle(session) : "")).trim();
	const [name, setName] = useState(original);
	const settled = useRef(false);

	const commit = () => {
		if (settled.current) return;
		settled.current = true;
		const trimmed = name.trim();
		if (trimmed && trimmed !== original) void useApp.getState().renameSession(trimmed, session);
		close();
	};

	const cancel = () => {
		if (settled.current) return;
		settled.current = true;
		close();
	};

	return (
		<Input
			aria-label={t("sessionMenu.name")}
			className={cn("h-7", className)}
			value={name}
			autoFocus
			onFocus={(e) => e.target.select()}
			onBlur={commit}
			onChange={(e) => setName(e.target.value)}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Escape") {
					e.preventDefault();
					cancel();
				}
				if (e.key === "Enter") {
					e.preventDefault();
					commit();
				}
			}}
		/>
	);
}

interface SessionAction {
	key: string;
	label: string;
	onSelect: () => void;
	destructive?: boolean;
	disabled?: boolean;
	title?: string;
	/** Draw a separator before this item. */
	separated?: boolean;
}

/**
 * The actions of a session, shared by the header's dropdown and the sidebar's context menu, plus the
 * delete confirmation. Rename and delete run after the menu has closed and restored focus, so the
 * rename input or the dialog keeps it.
 */
export function useSessionActions(session: SessionSummary, onRename: () => void, header = false) {
	const { t } = useTranslation();
	const [deleting, setDeleting] = useState(false);
	const [deleteFiles, setDeleteFiles] = useState(false);
	const pending = useRef<"rename" | "delete" | undefined>(undefined);
	const app = useApp.getState;
	const saved = Boolean(session.sessionPath);
	const archiveBlocked = !session.archived && session.running;
	const actions: SessionAction[] = [
		{ key: "rename", label: t("sessionMenu.rename"), onSelect: () => (pending.current = "rename") },
		...(session.archived
			? []
			: [
					{
						key: "pin",
						label: session.pinnedAt === undefined ? t("sessionMenu.pin") : t("sessionMenu.unpin"),
						disabled: !saved,
						onSelect: () => void app().setPinned(session, session.pinnedAt === undefined),
					},
				]),
		{
			key: "duplicate",
			label: header ? t("sessionMenu.duplicateSession") : t("sessionMenu.duplicate"),
			onSelect: () => void app().duplicateSession(session),
		},
		{
			key: "archive",
			label: session.archived ? t("sessionMenu.unarchive") : t("sessionMenu.archive"),
			disabled: !saved || archiveBlocked,
			title: archiveBlocked ? t("sessionMenu.archiveDisabledRunning") : undefined,
			separated: true,
			onSelect: () => void app().setArchived(session, !session.archived),
		},
		{
			key: "delete",
			label: header ? t("sessionMenu.deleteSession") : t("sessionMenu.delete"),
			destructive: true,
			disabled: !saved,
			onSelect: () => (pending.current = "delete"),
		},
	];
	const onCloseAutoFocus = (e: Event) => {
		if (!pending.current) return;
		e.preventDefault();
		if (pending.current === "rename") onRename();
		else setDeleting(true);
		pending.current = undefined;
	};
	const folderlessDelete = useFolderlessDeleteInfo(deleting && session.folderless ? session.sessionPath : undefined);
	const canDeleteFiles =
		folderlessDelete.status === "ready" && !folderlessDelete.info.sharedWith && !folderlessDelete.info.empty;
	const closeDelete = () => {
		setDeleting(false);
		setDeleteFiles(false);
	};
	const deleteDialog = (
		<Dialog open={deleting} onOpenChange={closeDelete}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("sessionMenu.confirmDelete")}</DialogTitle>
					<DialogDescription>{t("sessionMenu.deleteDescription")}</DialogDescription>
				</DialogHeader>
				<p className="truncate text-sm">{sessionTitle(session)}</p>
				<FolderlessDeleteNote state={folderlessDelete} />
				{canDeleteFiles && (
					<label className="flex items-center gap-2 text-sm">
						<input type="checkbox" checked={deleteFiles} onChange={(event) => setDeleteFiles(event.target.checked)} />
						{t("sessionMenu.deleteFiles")}
					</label>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={closeDelete}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						disabled={session.folderless && ["idle", "loading"].includes(folderlessDelete.status)}
						onClick={() => {
							closeDelete();
							void useApp.getState().deleteSession(session, canDeleteFiles && deleteFiles);
						}}
					>
						{t("sessionMenu.delete")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
	return { actions, onCloseAutoFocus, deleteDialog, requestDelete: () => setDeleting(true) };
}

type FolderlessInfo = MethodResult<"sessions.folderlessInfo">;

type FolderlessDeleteState =
	{ status: "idle" } | { status: "loading" } | { status: "ready"; info: FolderlessInfo } | { status: "error" };

function useFolderlessDeleteInfo(sessionPath: string | undefined): FolderlessDeleteState {
	const [state, setState] = useState<FolderlessDeleteState>({ status: "idle" });
	useEffect(() => {
		if (!sessionPath) {
			setState({ status: "idle" });
			return;
		}
		let current = true;
		setState({ status: "loading" });
		getClient()
			.request("sessions.folderlessInfo", { sessionPath })
			.then(
				(info) => current && setState({ status: "ready", info }),
				() => current && setState({ status: "error" }),
			);
		return () => {
			current = false;
		};
	}, [sessionPath]);
	return state;
}

/** The gateway rechecks ownership and sharing when the user confirms. */
function FolderlessDeleteNote({ state }: { state: FolderlessDeleteState }) {
	const { t } = useTranslation();
	const homeDir = useApp((s) => s.environment?.homeDir);
	if (state.status === "idle") return null;
	if (state.status === "loading") {
		return <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
	}
	if (state.status === "error") {
		return <p className="text-sm text-muted-foreground">{t("sessionMenu.deleteFolderFallback")}</p>;
	}
	const { info } = state;
	const dir = displayPath(info.dir, homeDir);
	if (info.empty)
		return <p className="break-all text-sm text-muted-foreground">{t("sessionMenu.emptyFolder", { dir })}</p>;
	const summary =
		info.sharedWith > 0
			? t("sessionMenu.deleteFolderShared", { dir })
			: t(info.truncated ? "sessionMenu.deleteFolderMore" : "sessionMenu.deleteFolder", {
					dir,
					count: info.files,
					size: formatBytes(info.bytes),
				});
	return (
		<div className="space-y-1 text-sm text-muted-foreground">
			<p className="break-all">{summary}</p>
			{info.sharedWith === 0 && <p>{t("sessionMenu.deleteFolderOutside")}</p>}
		</div>
	);
}

/** The session's actions behind a "…" button (chat header). */
export function SessionMenu({
	session,
	onRename,
	className,
	header = false,
}: {
	session: SessionSummary;
	onRename: () => void;
	className?: string;
	header?: boolean;
}) {
	const { t } = useTranslation();
	const { actions, onCloseAutoFocus, deleteDialog } = useSessionActions(session, onRename, header);
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size={header ? "icon-sm" : "icon-xs"}
						className={className}
						aria-label={t("common.actionsFor", { name: sessionTitle(session) })}
					>
						<Ellipsis />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
					{actions.map((action) => (
						<Fragment key={action.key}>
							{action.separated && <DropdownMenuSeparator />}
							<DropdownMenuItem
								variant={action.destructive ? "destructive" : "default"}
								disabled={action.disabled}
								title={action.title}
								className={action.disabled && action.title ? "data-disabled:pointer-events-auto" : undefined}
								onSelect={action.onSelect}
							>
								{action.label}
							</DropdownMenuItem>
						</Fragment>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
			{deleteDialog}
		</>
	);
}

/** Right-click menu with the given session actions around `children` (a sidebar row). */
export function SessionContextMenu({
	actions,
	onCloseAutoFocus,
	disabled,
	children,
}: {
	actions: SessionAction[];
	onCloseAutoFocus: (e: Event) => void;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<ContextMenu>
			<ContextMenuTrigger asChild disabled={disabled}>
				{children}
			</ContextMenuTrigger>
			<ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
				{actions.map((action) => (
					<Fragment key={action.key}>
						{action.separated && <ContextMenuSeparator />}
						<ContextMenuItem
							variant={action.destructive ? "destructive" : "default"}
							disabled={action.disabled}
							title={action.title}
							className={action.disabled && action.title ? "data-disabled:pointer-events-auto" : undefined}
							onSelect={action.onSelect}
						>
							{action.label}
						</ContextMenuItem>
					</Fragment>
				))}
			</ContextMenuContent>
		</ContextMenu>
	);
}
