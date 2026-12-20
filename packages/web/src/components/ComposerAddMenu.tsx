import type { BrowserStatus, SessionState } from "@argonium/shared";
import { BookOpen, CircleCheck, Globe, Loader2, Paperclip, Plus, Slash } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { SessionContent } from "@/components/conversation/SessionContent";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ComposerMenuContext, type ComposerMenuHost, MenuRowText } from "@/gui/adapters/composer-menu";
import { shortcutLabels } from "@/lib/shortcuts";
import { useSlot } from "@/slots/hooks";
import { getClient, useApp } from "@/stores/app";

export interface ComposerAddMenuProps {
	session: SessionState;
	onAttachFiles: () => void;
	/** Put `/<name> ` at the start of the draft; an empty name opens command completion. */
	onInsertCommand: (name: string) => void;
	onFocusEditor: () => void;
}

export function BrowserMenuRow({
	status,
	launching,
	onLaunch,
}: {
	status: BrowserStatus | null;
	launching: boolean;
	onLaunch: () => void;
}) {
	const { t } = useTranslation();
	if (status?.mode !== "chrome" || (!status.connected && !status.canLaunch)) return null;
	if (status.connected) {
		return (
			<DropdownMenuItem disabled>
				<Globe />
				<MenuRowText label={t("composer.menu.browserConnected")} />
				<CircleCheck className="ml-auto size-3.5 text-emerald-600 dark:text-emerald-400" />
			</DropdownMenuItem>
		);
	}
	return (
		<DropdownMenuItem disabled={launching} onSelect={onLaunch}>
			{launching ? <Loader2 className="animate-spin" /> : <Globe />}
			<MenuRowText label={t("composer.menu.openBrowser")} />
		</DropdownMenuItem>
	);
}

/**
 * The composer's "+" menu: the host's rows (attach, skills, slash commands), then rows plugins add
 * through the `composer.menu` slot (Goal, Plan mode, third-party extensions), plus Chrome launch when available.
 */
export function ComposerAddMenu({ session, onAttachFiles, onInsertCommand, onFocusEditor }: ComposerAddMenuProps) {
	const { t } = useTranslation();
	const hasSkills = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("sessions.skills"),
	);
	const hasBrowserModes = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("browser.modes"),
	);
	const [browserStatus, setBrowserStatus] = useState<BrowserStatus | null>(null);
	const [launching, setLaunching] = useState(false);
	const statusReqId = useRef(0);
	const pluginRows = useSlot("composer.menu", "session", session.sessionId);
	const host = useMemo<ComposerMenuHost>(() => ({ insertCommand: onInsertCommand }), [onInsertCommand]);

	const refreshBrowserStatus = useCallback(async () => {
		if (!hasBrowserModes) return;
		const id = ++statusReqId.current;
		try {
			const next = await getClient().request("browser.status", {});
			if (id === statusReqId.current) setBrowserStatus(next);
		} catch {
			// Ignore transient probe errors in the quick-action menu.
		}
	}, [hasBrowserModes]);

	useEffect(() => {
		if (!hasBrowserModes) {
			statusReqId.current++;
			setBrowserStatus(null);
			return;
		}
		void refreshBrowserStatus();
	}, [hasBrowserModes, refreshBrowserStatus]);

	const launchBrowser = async () => {
		setLaunching(true);
		// The menu closes on select, so the row's spinner is never seen: show progress as a toast.
		const toastId = toast.loading(t("composer.menu.openingBrowser"));
		try {
			const next = await getClient().request("browser.launch", {});
			statusReqId.current++;
			setBrowserStatus(next);
			toast.success(t("composer.menu.browserOpened"), { id: toastId });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : String(err), { id: toastId });
		} finally {
			setLaunching(false);
		}
	};

	const enabledSkills = (session.skills ?? []).filter((skill) => skill.enabled);
	const showSkills = hasSkills && enabledSkills.length > 0;
	const showBrowser =
		hasBrowserModes && browserStatus?.mode === "chrome" && (browserStatus.connected || browserStatus.canLaunch);

	return (
		<DropdownMenu
			modal={false}
			onOpenChange={(open) => {
				if (open) void refreshBrowserStatus();
			}}
		>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					className="rounded-full text-muted-foreground"
					title={t("composer.addMenu")}
					aria-label={t("composer.addMenu")}
				>
					<Plus />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				side="top"
				className="w-auto min-w-60 max-w-96"
				// Resume typing after a draft action, but don't steal focus from an outside click.
				onCloseAutoFocus={(e) => {
					e.preventDefault();
					if (document.activeElement === document.body) onFocusEditor();
				}}
			>
				<ComposerMenuContext.Provider value={host}>
					<DropdownMenuItem onSelect={onAttachFiles}>
						<Paperclip />
						<MenuRowText label={t("composer.menu.attach")} />
						<DropdownMenuShortcut>{shortcutLabels.attach}</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onInsertCommand("")}>
						<Slash />
						<MenuRowText label={t("composer.menu.slashCommands")} />
						<DropdownMenuShortcut>/</DropdownMenuShortcut>
					</DropdownMenuItem>
					{showSkills && (
						<DropdownMenuSub>
							<DropdownMenuSubTrigger>
								<BookOpen />
								<MenuRowText label={t("composer.menu.skills")} />
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent className="max-h-72 w-72 overflow-y-auto">
								{enabledSkills.map((skill) => (
									<DropdownMenuItem
										key={skill.path}
										title={skill.description || skill.name}
										onSelect={() => onInsertCommand(`skill:${skill.name}`)}
									>
										<div className="min-w-0 flex-1">
											<div className="truncate">{skill.name}</div>
											{skill.description && (
												<div className="truncate text-xs text-muted-foreground">{skill.description}</div>
											)}
										</div>
									</DropdownMenuItem>
								))}
							</DropdownMenuSubContent>
						</DropdownMenuSub>
					)}
					{pluginRows.length > 0 && (
						<>
							{/* A plugin row may render nothing; drop the separator when none do. */}
							<DropdownMenuSeparator className="[&:has(+[role=group]:empty)]:hidden" />
							<DropdownMenuGroup>
								{pluginRows.map((entry) => {
									const Component = entry.component;
									return <SessionContent key={entry.id} component={Component} sessionId={session.sessionId} />;
								})}
							</DropdownMenuGroup>
						</>
					)}
					{showBrowser && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuGroup>
								<BrowserMenuRow status={browserStatus} launching={launching} onLaunch={() => void launchBrowser()} />
							</DropdownMenuGroup>
						</>
					)}
				</ComposerMenuContext.Provider>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
