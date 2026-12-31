import { RefreshCw } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AddProjectDialog } from "@/components/AddProjectDialog";
import { AdminSetup } from "@/components/AdminSetup";
import { ChatView } from "@/components/ChatView";
import { connectionErrorText } from "@/components/ConnectionFailed";
import { ConnectScreen } from "@/components/ConnectScreen";
import { LiveVoiceHost } from "@/components/LiveVoiceButton";
import { MemberWorkspace } from "@/components/MemberWorkspace";
import { Onboarding } from "@/components/Onboarding";
import { RenderBoundary } from "@/components/RenderBoundary";
import { Sidebar, SidebarToggle } from "@/components/Sidebar";
import { SkydiveHost as ExperimentalHost } from "@/components/SkydiveHost";
import { StatusBanner } from "@/components/StatusBanner";
import { SettingsDialog } from "@/components/settings/SettingsHost";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Welcome } from "@/components/Welcome";
import { WindowControls } from "@/components/WindowControls";
import { GuiDialogHost } from "@/gui/adapters/dialogs";
import { DesktopOverlayHost } from "@/gui/surfaces/desktop";
import { OverlayHost } from "@/gui/surfaces/overlay";
import {
	type ConnectionConfig,
	type PendingPairing,
	readConnectionConfig,
	saveConnectionConfig,
	takePendingPairing,
} from "@/lib/connection";
import { shortcutLabels, useGlobalShortcuts } from "@/lib/shortcuts";
import { useResolvedTheme } from "@/lib/theme";
import { useBuiltinSlots } from "@/slots/builtin-gui";
import { useActiveSession, useApp } from "@/stores/app";
import { useSidebar } from "@/stores/sidebar";
import { useUsers } from "@/stores/users";

const SkydiveHost = __ARGONIUM_EXPERIMENTAL__ ? ExperimentalHost : Fragment;

export function App() {
	const theme = useResolvedTheme();
	useBuiltinSlots();
	return (
		<TooltipProvider delayDuration={300}>
			<div data-tauri-drag-region="" className="window-drag-strip" aria-hidden="true" />
			<WindowControls />
			<RenderBoundary fallback={(error) => <AppCrashFallback error={error} />}>
				<Shell />
			</RenderBoundary>
			<Toaster position="top-center" theme={theme} />
		</TooltipProvider>
	);
}

function AppCrashFallback({ error }: { error: Error }) {
	const { t } = useTranslation();
	return (
		<div className="flex h-full items-center justify-center p-6">
			<div className="w-full max-w-md space-y-4">
				<h1 className="text-xl font-semibold">{t("desktop.crash.title")}</h1>
				<p className="text-sm text-muted-foreground">{t("desktop.crash.description")}</p>
				{error.message && (
					<pre className="max-h-32 overflow-auto rounded-md bg-destructive/10 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-destructive">
						{error.message}
					</pre>
				)}
				<div className="flex items-center gap-2">
					<Button variant="outline" onClick={() => window.location.reload()}>
						<RefreshCw />
						{t("desktop.crash.reload")}
					</Button>
				</div>
			</div>
		</div>
	);
}

function Shell() {
	const member = useApp((s) => s.memberView);
	const drawer = useSidebar((s) => s.narrow && !s.collapsed);
	const needsSetup = useUsers((state) => state.users.some((user) => user.current && user.owner && user.needsSetup));
	// A pairing link wins over a stored connection: it means "connect this device to that gateway".
	const [pairing, setPairing] = useState<PendingPairing | undefined>(() => takePendingPairing());
	const [config, setConfig] = useState<ConnectionConfig | undefined>(() =>
		pairing ? undefined : readConnectionConfig(),
	);
	const connect = useApp((s) => s.connect);
	const disconnect = useApp((s) => s.disconnect);
	const connection = useApp((s) => s.connection);
	const hasActive = useApp((s) => Boolean(s.activeSessionId && s.sessionStates[s.activeSessionId]));

	// Opening a new `#token=` link in an already loaded tab only changes the hash.
	useEffect(() => {
		const onHashChange = () => {
			const pending = takePendingPairing();
			if (pending) {
				setPairing(pending);
				setConfig(undefined);
				return;
			}
			const next = readConnectionConfig();
			if (next) setConfig(next);
		};
		window.addEventListener("hashchange", onHashChange);
		return () => window.removeEventListener("hashchange", onHashChange);
	}, []);

	useEffect(() => {
		if (!config) return;
		connect(config);
		return () => disconnect();
	}, [config, connect, disconnect]);

	if (!config || connection?.status === "failed") {
		return (
			<ConnectScreen
				error={connection?.status === "failed" ? connectionErrorText(connection.error, "Argonium gateway") : undefined}
				pairing={pairing}
				onConnect={(next) => {
					setPairing(undefined);
					saveConnectionConfig(next);
					setConfig({ ...next });
				}}
			/>
		);
	}

	if (member)
		return connection?.status === "connected" ? <MemberWorkspace key={connection.instanceId} /> : <StatusBanner />;
	return (
		<div className="flex h-full bg-sidebar">
			<KeyboardShortcuts />
			<AdminSetup />
			{/* One question at a time: the tour waits until the administrator has a name. */}
			{!needsSetup && connection?.status === "connected" && <Onboarding key={connection.instanceId} />}
			<SkydiveHost>
				<SettingsDialog />
				<GuiDialogHost />
				<OverlayHost />
				<DesktopOverlayHost />
				<AddProjectDialog />
				<Sidebar />
			</SkydiveHost>
			<main inert={drawer} className="window-workspace workspace-frame flex min-w-0 flex-1 flex-col">
				<div className="workspace-sheet flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
					<div className="window-offline-banner">
						<StatusBanner />
					</div>
					<LiveVoiceHost>{hasActive ? <ActiveChat /> : <Welcome />}</LiveVoiceHost>
				</div>
			</main>
			<SidebarToggle />
		</div>
	);
}

// Owns the active-session subscription so per-event state changes re-render only the chat, not the whole shell.
function ActiveChat() {
	const active = useActiveSession();
	if (!active) return null;
	return (
		<RenderBoundary resetKey={active.sessionId} fallback={(error) => <AppCrashFallback error={error} />}>
			<ChatView session={active} />
		</RenderBoundary>
	);
}

function KeyboardShortcuts() {
	const { t } = useTranslation();
	const { helpOpen, setHelpOpen } = useGlobalShortcuts();
	return (
		<Dialog open={helpOpen} onOpenChange={setHelpOpen}>
			<DialogContent className="sm:max-w-sm" aria-describedby={undefined}>
				<DialogTitle>{t("shortcuts.title")}</DialogTitle>
				<dl className="space-y-2 text-sm">
					{[
						[t("common.newSession"), shortcutLabels.newSession],
						[t("shortcuts.switchSession"), shortcutLabels.switchSession],
						[t("shortcuts.toggleSidebar"), shortcutLabels.toggleSidebar],
						[t("shortcuts.toggleSidePanel"), shortcutLabels.toggleSidePanel],
						[t("quickOpen.title"), shortcutLabels.quickOpen],
						[t("shortcuts.stop"), "Esc"],
						[t("shortcuts.focus"), shortcutLabels.focus],
						[t("settings.title"), shortcutLabels.settings],
						[t("shortcuts.type"), t("shortcuts.printable")],
						[t("shortcuts.title"), "?"],
					].map(([label, keys]) => (
						<div key={label} className="flex justify-between gap-3">
							<dt>{label}</dt>
							<dd>
								<kbd>{keys}</kbd>
							</dd>
						</div>
					))}
				</dl>
			</DialogContent>
		</Dialog>
	);
}
