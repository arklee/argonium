import type { BrowserStatus, ConnectionState } from "@argonium/shared";
import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { createStore, useStore } from "zustand";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { getClient, useApp } from "@/stores/app";

export const DEBUG_ENDPOINT = "http://127.0.0.1:9222";
type Action = "launch" | "stop";

export function browserAvailable(status: BrowserStatus | null) {
	return (
		status?.mode === "chrome" &&
		!status.connected &&
		status.canLaunch &&
		(!status.managedState || status.managedState === "ready" || status.managedState === "failed")
	);
}

export function browserConnected(status: BrowserStatus | null) {
	return status?.mode === "chrome" && status.connected && (!status.managedState || status.managedState === "running");
}

export function browserCompleted(action: Action, status: BrowserStatus) {
	if (status.error) return false;
	if (action === "launch") return browserConnected(status);
	return (
		!status.connected &&
		!status.canStop &&
		(status.managedState === "ready" || (!status.managedState && status.canLaunch))
	);
}

// One request queue per connection: the menu and settings may both be mounted.
export function createBrowserStore(connection?: ConnectionState) {
	const store = createStore(() => ({
		status: null as BrowserStatus | null,
		checking: false,
		action: null as Action | null,
	}));
	let generation = 0;
	async function refresh() {
		const { checking, action } = store.getState();
		if (checking || action) return;
		const id = ++generation;
		store.setState({ checking: true });
		try {
			const client = getClient();
			if (client.connection !== connection) return store.setState({ status: null, checking: false });
			const status = await client.request("browser.status", {}, { timeoutMs: 5000 });
			if (generation === id) store.setState({ status, checking: false });
		} catch {
			if (generation === id) store.setState({ status: null, checking: false });
		}
	}
	async function run(action: Action) {
		const current = store.getState();
		if (current.action || !(action === "launch" ? browserAvailable(current.status) : current.status?.canStop)) return;
		const client = getClient();
		if (client.connection !== connection) return;
		generation++;
		store.setState({ action, checking: false });
		try {
			const method = action === "launch" ? "browser.launch" : "browser.stop";
			const status = await client.request(method, {}, { timeoutMs: 30000 });
			store.setState({ status, action: null });
			return client.connection === connection ? status : undefined;
		} catch (error) {
			// A timeout doesn't tell us whether Chrome actually started or exited.
			store.setState({ status: null, action: null });
			void refresh();
			throw error;
		}
	}
	return { store, refresh, run };
}

type BrowserStore = ReturnType<typeof createBrowserStore>;
const browsers = new WeakMap<ConnectionState, BrowserStore>();
const disabled = /* @__PURE__ */ createBrowserStore();

export function useBrowserControls() {
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	const capabilities = connection?.status === "connected" ? connection.capabilities : [];
	const managed = capabilities.includes("browser.launch");
	let browser = disabled;
	if (connection && (managed || capabilities.includes("browser.modes"))) {
		browser = browsers.get(connection) ?? createBrowserStore(connection);
		browsers.set(connection, browser);
	}
	const { status, checking, action } = useStore(browser.store);
	const [confirmation, setConfirmation] = useState<{ browser: BrowserStore; action: Action } | null>(null);
	const stopping = confirmation?.action === "stop";
	const refresh = browser === disabled ? undefined : browser.refresh;
	useEffect(() => {
		setConfirmation(null);
		void refresh?.();
	}, [refresh]);

	async function run(next: Action) {
		setConfirmation(null);
		const id = toast.loading(
			t(next === "launch" ? "composer.menu.openingBrowser" : "settings.browser.managed.stopping"),
		);
		try {
			const result = await browser.run(next);
			if (!result) toast.dismiss(id);
			else if (browserCompleted(next, result))
				toast.success(t(next === "launch" ? "composer.menu.browserOpened" : "settings.browser.managed.stopped"), {
					id,
				});
			else toast.error(result.error || t("settings.browser.managed.incomplete"), { id });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error), { id });
		}
	}

	return {
		status,
		checking,
		action,
		refresh,
		launch: () => (managed ? setConfirmation({ browser, action: "launch" }) : void run("launch")),
		stop: () => setConfirmation({ browser, action: "stop" }),
		dialog: managed && confirmation?.browser === browser && (
			<Dialog open onOpenChange={() => setConfirmation(null)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<ShieldAlert className="mb-2 size-6 text-amber-600 dark:text-amber-400" />
						<DialogTitle>
							{t(stopping ? "settings.browser.managed.confirmStop" : "settings.browser.managed.confirm")}
						</DialogTitle>
						<DialogDescription>
							{stopping ? (
								t("settings.browser.managed.stopHint")
							) : (
								<>
									{t("settings.browser.managed.debug", { endpoint: DEBUG_ENDPOINT })}{" "}
									{t("settings.browser.managed.risk")}
								</>
							)}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setConfirmation(null)}>
							{t("common.cancel")}
						</Button>
						<Button
							variant={stopping ? "destructive" : "default"}
							disabled={!!action || (stopping ? !status?.canStop : !browserAvailable(status))}
							onClick={() => void run(confirmation.action)}
						>
							{t(stopping ? "settings.browser.managed.stop" : "settings.browser.launch")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		),
	};
}
