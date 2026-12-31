import { MonitorPlay } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { lazyFeature } from "@/components/lazyFeature";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { automationFeatures } from "@/lib/host-features";
import { useApp } from "@/stores/app";

const Panel = /* @__PURE__ */ lazyFeature(() => import("./SkydivePanel").then((m) => m.SkydivePanel));
const Launcher = /* @__PURE__ */ createContext<(() => void) | undefined>(undefined);
function useLauncher() {
	return useContext(Launcher);
}
export const useOpenSkydive = __ARGONIUM_EXPERIMENTAL__ ? useLauncher : () => undefined;

/** One capture owner per Desktop window, independent of settings and the active chat. */
export function SkydiveHost({ children }: { children: ReactNode }) {
	const { t } = useTranslation(undefined, { keyPrefix: "skydive" });
	const connection = useApp((s) => s.connection);
	const available = automationFeatures(connection).skydive;
	const [open, setOpen] = useState(false);
	const launch = useCallback(() => setOpen(true), []);
	useEffect(() => {
		if (!available) setOpen(false);
	}, [available]);
	return (
		<Launcher.Provider value={available ? launch : undefined}>
			{children}
			{available && open && (
				<Dialog open onOpenChange={setOpen}>
					<DialogContent
						aria-describedby={undefined}
						className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
						onPointerDownOutside={(event) => {
							// A click in a floating control or on the backdrop must not silently end capture.
							if (document.querySelector("[data-skydive-active]")) event.preventDefault();
						}}
					>
						<DialogTitle className="flex items-center gap-2 pr-6">
							<MonitorPlay className="size-5" />
							{t("title")}
							<Badge variant="secondary">{t("experimental")}</Badge>
						</DialogTitle>
						<Panel />
					</DialogContent>
				</Dialog>
			)}
		</Launcher.Provider>
	);
}
