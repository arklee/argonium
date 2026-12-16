import { create } from "zustand";
import { useDesktop } from "@/stores/desktop";

/**
 * Whether extension UI runs in the app's own React tree for the active connection (decisions D28 S6). A local
 * preference per connection, on by default: extensions already run with full access on the backend machine, so
 * only an SSH host the user does not fully trust is worth switching off (its UI then runs in sandboxed iframes).
 */

const storageKey = "argon.extensionUiTrust";

function read(): Record<string, boolean> {
	try {
		const value = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
		return value && typeof value === "object" ? (value as Record<string, boolean>) : {};
	} catch {
		return {};
	}
}

const useTrustStore = create<{ byConnection: Record<string, boolean> }>(() => ({ byConnection: read() }));

/** The connection the preference is kept for; a plain browser has a single one. */
function useConnectionKey(): string {
	return useDesktop((s) => s.activeId) || "browser";
}

export function useExtensionUiTrusted(): boolean {
	const key = useConnectionKey();
	return useTrustStore((s) => s.byConnection[key] ?? true);
}

export function useSetExtensionUiTrusted(): (trusted: boolean) => void {
	const key = useConnectionKey();
	return (trusted) => {
		const byConnection = { ...useTrustStore.getState().byConnection, [key]: trusted };
		useTrustStore.setState({ byConnection });
		try {
			localStorage.setItem(storageKey, JSON.stringify(byConnection));
		} catch {
			// Kept for this page only.
		}
	};
}
