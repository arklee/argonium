import type { BrowserStatus, SessionState } from "@argonium/shared";
import { BookOpen, CircleCheck, Globe, Paperclip, Plus, Slash } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { SessionContent } from "@/components/conversation/SessionContent";
import { LoadingRing } from "@/components/LoadingRing";
import { browserAvailable, browserConnected, useBrowserControls } from "@/components/ManagedBrowser";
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
import { useApp } from "@/stores/app";

// The hook selection is fixed for the lifetime of this build.
const useOptionalBrowser = __ARGONIUM_EXPERIMENTAL__ ? useBrowserControls : () => undefined;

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
	if (browserConnected(status)) {
		return (
			<DropdownMenuItem disabled>
				<Globe />
				<MenuRowText label={t("composer.menu.browserConnected")} />
				<CircleCheck className="ml-auto size-3.5 text-emerald-600 dark:text-emerald-400" />
			</DropdownMenuItem>
		);
	}
	if (!browserAvailable(status)) return null;
	return (
		<DropdownMenuItem disabled={launching} onSelect={onLaunch}>
			{launching ? <LoadingRing /> : <Globe />}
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
	const browser = useOptionalBrowser();
	const pluginRows = useSlot("composer.menu", "session", session.sessionId);
	const host = useMemo<ComposerMenuHost>(() => ({ insertCommand: onInsertCommand }), [onInsertCommand]);

	const enabledSkills = (session.skills ?? []).filter((skill) => skill.enabled);
	const showSkills = hasSkills && enabledSkills.length > 0;
	const showBrowser =
		__ARGONIUM_EXPERIMENTAL__ && browser && (browserConnected(browser.status) || browserAvailable(browser.status));

	return (
		<DropdownMenu
			modal={false}
			onOpenChange={(open) => {
				if (open) void browser?.refresh?.();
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
					{__ARGONIUM_EXPERIMENTAL__ && showBrowser && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuGroup>
								<BrowserMenuRow status={browser.status} launching={!!browser.action} onLaunch={browser.launch} />
							</DropdownMenuGroup>
						</>
					)}
				</ComposerMenuContext.Provider>
			</DropdownMenuContent>
			{browser?.dialog}
		</DropdownMenu>
	);
}
