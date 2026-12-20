import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingRing } from "@/components/LoadingRing";
import { Button } from "@/components/ui/button";
import { useApp } from "@/stores/app";

export function StatusBanner() {
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	const reconnectNow = useApp((s) => s.reconnectNow);

	const retryInMs = connection?.status === "disconnected" ? connection.retryInMs : undefined;
	const [seconds, setSeconds] = useState(Math.ceil((retryInMs ?? 0) / 1000));

	useEffect(() => {
		if (retryInMs === undefined) return;
		setSeconds(Math.ceil(retryInMs / 1000));
		const deadline = Date.now() + retryInMs;
		const timer = window.setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 250);
		return () => window.clearInterval(timer);
	}, [retryInMs]);

	if (connection?.status === "connected" || connection?.status === "failed" || !connection) {
		return null;
	}

	if (connection.status === "connecting" && connection.attempt === 0) return null;

	const summary = retryInMs === undefined ? t("connection.offline") : t("connection.offlineCountdown", { seconds });
	const isRetryingNow = connection.status === "connecting";

	return (
		<div
			role="status"
			className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b bg-amber-500/10 px-4 py-1.5 text-sm"
		>
			<div className="flex min-w-0 flex-1 items-center gap-2">
				{isRetryingNow && <LoadingRing className="size-3.5 text-amber-600 dark:text-amber-400" />}
				<span className="truncate">{summary}</span>
			</div>
			<div className="flex shrink-0 items-center gap-2">
				{connection.status === "disconnected" && (
					<Button size="xs" variant="outline" onClick={() => reconnectNow()}>
						<RefreshCw />
						{t("connection.retryNow")}
					</Button>
				)}
			</div>
		</div>
	);
}
