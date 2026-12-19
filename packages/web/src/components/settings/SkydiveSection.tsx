import type { AiServiceChoice } from "@argonium/shared";
import { Monitor } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { runSkydive, type ScreenSession, type SkydivePhase, type SkydiveResult } from "@/lib/skydive";
import { getClient } from "@/stores/app";
import { Choice, Row } from "./parts";
import { ServiceRow } from "./ServiceRow";

export function SkydiveSection({ accounts }: { accounts: AiServiceChoice[] }) {
	const { t } = useTranslation(undefined, { keyPrefix: "skydive" });
	const [selected, select] = useState("");
	const source = accounts.find((a) => a.id === selected)?.id ?? accounts[0]?.id;
	const [phase, setPhase] = useState<SkydivePhase>();
	const [result, setResult] = useState<SkydiveResult>();
	const [session, setSession] = useState<ScreenSession>();
	const [question, setQuestion] = useState("");
	const [delivery, setDelivery] = useState<"sent" | "accepted">();
	const [labels, setLabels] = useState<string[]>([]);
	const [skipped, setSkipped] = useState(false);
	const current = useRef<AbortController | null>(null);
	const clearSession = useCallback(() => {
		setPhase(undefined);
		setSession(undefined);
		setQuestion("");
		setDelivery(undefined);
		setLabels([]);
		setSkipped(false);
	}, []);
	useEffect(() => {
		setResult(undefined);
		clearSession();
		if (!source) return;
		return () => {
			current.current?.abort();
			current.current = null;
		};
	}, [source, clearSession]);
	async function start(share: boolean) {
		if (!source || current.current) return;
		const c = new AbortController();
		current.current = c;
		setResult(undefined);
		setPhase("preparing");
		try {
			const screen = share
				? {
						ready: setSession,
						accepted: () => setDelivery("accepted"),
						label: (text: string) => setLabels((prev) => [...prev.slice(-3), text]),
						skipped: () => setSkipped(true),
					}
				: undefined;
			const status = await runSkydive(getClient(), source, c.signal, setPhase, screen);
			if (!c.signal.aborted) setResult(status);
		} catch {
			if (!c.signal.aborted) setResult("unsupported");
		} finally {
			if (current.current === c) {
				current.current = null;
				clearSession();
			}
		}
	}
	return (
		<ServiceRow
			icon={Monitor}
			title={
				<>
					{t("title")}
					<Badge variant="secondary" className="text-muted-foreground">
						{t("experimental")}
					</Badge>
				</>
			}
			summary={t("hint")}
			onOpenChange={(open) => {
				if (!open) current.current?.abort();
			}}
		>
			{source ? (
				<Row responsive label={t("account")}>
					<Choice
						ariaLabel={t("account")}
						value={source}
						onChange={select}
						disabled={!!phase}
						options={accounts.map((a) => ({ value: a.id, label: a.name }))}
					/>
				</Row>
			) : (
				<p className="pt-3 text-[13px] leading-5 text-muted-foreground">{t("login")}</p>
			)}
			<div className="space-y-3">
				{source && !phase && (
					<div className="space-y-1 text-[13px] leading-5 text-muted-foreground">
						<p>{t("notice")}</p>
						<p>{t("usage")}</p>
					</div>
				)}
				{source && (
					<div className="flex flex-wrap items-center justify-end gap-2">
						{(phase || result) && (
							<p role="status" className="min-w-40 flex-1 text-[13px] leading-5">
								{t(phase ?? result!)}
							</p>
						)}
						{phase ? (
							<Button
								type="button"
								size="sm"
								variant={session ? "destructive" : "outline"}
								onClick={() => current.current?.abort()}
							>
								{t(session ? "stop" : "cancel")}
							</Button>
						) : (
							<>
								<Button type="button" size="sm" variant="outline" onClick={() => void start(false)}>
									{t("check")}
								</Button>
								<Button type="button" size="sm" onClick={() => void start(true)}>
									{t("share")}
								</Button>
							</>
						)}
					</div>
				)}
				{session && (
					<>
						<form
							className="flex items-center gap-2"
							onSubmit={(e) => {
								e.preventDefault();
								if (session.ask(question)) {
									setQuestion("");
									setDelivery("sent");
								}
							}}
						>
							<Input
								aria-label={t("question")}
								placeholder={t("question")}
								autoComplete="off"
								maxLength={2000}
								value={question}
								onChange={(e) => setQuestion(e.target.value)}
							/>
							<Button type="submit" size="sm" disabled={!question.trim()}>
								{t("ask")}
							</Button>
						</form>
						{delivery && (
							<p role="status" className="text-xs text-muted-foreground">
								{t(delivery)}
							</p>
						)}
						{skipped && <p className="text-xs text-muted-foreground">{t("skipped")}</p>}
						<div aria-live="polite" className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm">
							{labels.join("\n")}
						</div>
					</>
				)}
			</div>
		</ServiceRow>
	);
}
