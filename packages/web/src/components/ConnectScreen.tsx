import { isRelayUrl } from "@argonium/shared";
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	type ConnectionConfig,
	DEFAULT_BACKEND_URL,
	looksLikePairingCode,
	type PendingPairing,
	pairDevice,
} from "@/lib/connection";

export function ConnectScreen({
	error,
	pairing,
	onConnect,
}: {
	error?: string;
	/** A pairing code that came in with the link: redeemed at once. */
	pairing?: PendingPairing;
	onConnect: (config: ConnectionConfig) => void;
}) {
	const { t } = useTranslation();
	const [url, setUrl] = useState(pairing?.url ?? DEFAULT_BACKEND_URL);
	const [secret, setSecret] = useState("");
	const [busy, setBusy] = useState(false);
	const [pairError, setPairError] = useState<string>();

	const pair = async (request: PendingPairing) => {
		setBusy(true);
		setPairError(undefined);
		try {
			onConnect(await pairDevice(request));
		} catch (cause) {
			setPairError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: a link's pairing code is redeemed once, on arrival
	useEffect(() => {
		if (pairing) void pair(pairing);
	}, [pairing?.code]);

	const shown = pairError ?? error;
	return (
		<div className="flex h-full items-center justify-center p-6">
			<form
				className="w-full max-w-sm space-y-4"
				onSubmit={(e) => {
					e.preventDefault();
					const value = secret.trim();
					if (!value || busy) return;
					// Through a relay only a paired device connects, so anything that is not a device token is a link code.
					const pairing = isRelayUrl(url.trim()) ? !value.startsWith("dev_") : looksLikePairingCode(value);
					if (pairing) void pair({ url: url.trim(), code: value });
					else onConnect({ url: url.trim(), token: value });
				}}
			>
				<div className="space-y-1">
					<h1 className="text-xl font-semibold">{t("connection.title")}</h1>
					<p className="text-sm text-muted-foreground">
						<Trans
							t={t}
							i18nKey="connection.instructions"
							components={{ command: <code className="rounded bg-muted px-1" /> }}
						/>
					</p>
				</div>
				{shown && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{shown}</p>}
				<div className="space-y-1.5">
					<label htmlFor="argon-backend-url" className="text-sm font-medium">
						{t("connection.backendUrl")}
					</label>
					<Input
						id="argon-backend-url"
						value={url}
						onChange={(e) => setUrl(e.target.value)}
						autoCapitalize="off"
						autoCorrect="off"
						spellCheck={false}
					/>
					<p className="text-xs text-muted-foreground">{t("connection.backendUrlHint")}</p>
				</div>
				<div className="space-y-1.5">
					<label htmlFor="argon-token" className="text-sm font-medium">
						{t("connection.token")}
					</label>
					<Input
						id="argon-token"
						value={secret}
						onChange={(e) => setSecret(e.target.value)}
						autoCapitalize="characters"
						autoCorrect="off"
						autoComplete="off"
						spellCheck={false}
					/>
				</div>
				<Button type="submit" className="w-full" disabled={!secret.trim() || busy}>
					{busy ? t("connection.pairing") : t("connection.connect")}
				</Button>
			</form>
		</div>
	);
}
