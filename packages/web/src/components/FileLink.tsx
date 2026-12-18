import type { FileDiff } from "@argonium/shared";
import { FileCode2, FileSearch } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { useComposer } from "@/lib/composer-insert";
import { fileLinkIconName, resolveFileLinkPaths, resolveFilePaths } from "@/lib/file-links";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useDesktop } from "@/stores/desktop";

/** A path that opens in the file panel. */
export function FileLink({
	target,
	diffs,
	className,
	children,
}: {
	target: string;
	diffs?: FileDiff[];
	className?: string;
	children?: ReactNode;
}) {
	const { t } = useTranslation();
	const files = useFileNavigation();
	return (
		<button
			type="button"
			disabled={!files}
			title={`${t("files.open")}: ${target}`}
			onClick={(e) => {
				e.stopPropagation();
				files?.open({ target, diffs });
			}}
			className={cn("min-w-0 truncate text-left hover:underline", className)}
		>
			{children ?? target}
		</button>
	);
}

/** Icon button next to a tool call or changed file that opens it in the file panel. */
export function OpenFileButton({
	target,
	literal,
	relativeTo,
	diffs,
	className,
	onOpen,
}: {
	target: string;
	relativeTo?: string;
	literal?: boolean;
	diffs?: FileDiff[];
	className?: string;
	onOpen?: () => void;
}) {
	const { t } = useTranslation();
	const files = useFileNavigation();
	if (!files) return null;
	return (
		<Button
			variant="ghost"
			size="icon-xs"
			aria-label={`${t("files.open")}: ${target}`}
			title={t("files.open")}
			onClick={(e) => {
				e.stopPropagation();
				if (files.open({ target, relativeTo, diffs, literal })) onOpen?.();
			}}
			className={cn("shrink-0 text-muted-foreground", className)}
		>
			<FileSearch />
		</Button>
	);
}

/**
 * Shared context-menu items for a single file: add to chat, copy paths / name, and (local desktop only) open in
 * the system app or reveal it. Callers put their own leading items (Open, Close) before these.
 */
export function FilePathMenuItems({ target, cwd, markdown }: { target: string; cwd?: string; markdown?: boolean }) {
	const { t } = useTranslation();
	const isLocalDesktop = useDesktop((s) => s.available && (!s.connections.length || s.activeId === "local"));
	const openLocalPath = useDesktop((s) => s.openLocalPath);
	const revealLocalPath = useDesktop((s) => s.revealLocalPath);
	const { absolutePath, relativePath, fileName } = markdown
		? resolveFileLinkPaths(target, cwd, true)
		: resolveFilePaths(target, cwd);
	const composer = useComposer();

	const copy = (text: string) =>
		navigator.clipboard.writeText(text).then(
			() => toast(t("files.pathCopied")),
			() => toast.error(t("chat.copyFailed")),
		);
	const addToChat = () => {
		if (!composer?.addPath({ path: absolutePath, ref: relativePath, name: fileName, isDir: false }))
			toast(t("files.noComposer"));
	};

	return (
		<>
			<ContextMenuItem onSelect={addToChat}>{t("files.addToChat")}</ContextMenuItem>
			<ContextMenuSeparator />
			<ContextMenuItem onSelect={() => copy(absolutePath)}>{t("files.copyAbsolutePath")}</ContextMenuItem>
			<ContextMenuItem onSelect={() => copy(relativePath)}>{t("files.copyRelativePath")}</ContextMenuItem>
			<ContextMenuItem onSelect={() => copy(fileName)}>{t("files.copyFileName")}</ContextMenuItem>
			{isLocalDesktop && !absolutePath.startsWith("~") && (
				<>
					<ContextMenuSeparator />
					<ContextMenuItem onSelect={() => void openLocalPath(absolutePath)}>{t("files.openInSystem")}</ContextMenuItem>
					<ContextMenuItem onSelect={() => void revealLocalPath(absolutePath)}>
						{t("files.revealInExplorer")}
					</ContextMenuItem>
				</>
			)}
		</>
	);
}

/** Inline file link in Markdown replies: opens on click, shows the path in a tooltip, and offers a context menu. */
export function MarkdownFileLink({ target, cwd, children }: { target: string; cwd?: string; children?: ReactNode }) {
	const { t } = useTranslation();
	const activeCwd = useApp((s) => (s.activeSessionId ? s.sessionStates[s.activeSessionId]?.cwd : undefined));
	const effectiveCwd = cwd ?? activeCwd;
	const files = useFileNavigation();
	const open = () => files?.open({ target, relativeTo: cwd });
	const iconName = fileLinkIconName(target);

	return (
		<ContextMenu>
			<Tooltip>
				<TooltipTrigger asChild>
					<ContextMenuTrigger asChild>
						<button
							type="button"
							data-streamdown="link"
							aria-disabled={!files}
							onClick={open}
							className="wrap-anywhere -mx-0.5 appearance-none rounded px-1 text-start font-normal text-file-link transition-colors hover:bg-muted dark:hover:bg-white/10"
						>
							<FileCode2 aria-hidden="true" className="mr-1 inline-block size-3.5 shrink-0 align-[-0.14em]" />
							{children}
						</button>
					</ContextMenuTrigger>
				</TooltipTrigger>
				<TooltipContent className="max-w-md break-all border border-border bg-popover font-mono text-popover-foreground shadow-md [&>svg]:bg-popover [&>svg]:fill-popover">
					{iconName}
				</TooltipContent>
			</Tooltip>
			<ContextMenuContent>
				<ContextMenuItem disabled={!files} onSelect={open}>
					{t("files.open")}
				</ContextMenuItem>
				<FilePathMenuItems target={target} cwd={effectiveCwd} markdown />
			</ContextMenuContent>
		</ContextMenu>
	);
}
