import {
	AgentClientError,
	type SessionSummary,
	type SharedConversation,
	type SharedMessage,
	type SharedTranscript,
} from "@argonium/shared";
import {
	ArrowUp,
	ChevronLeft,
	Eye,
	Loader2,
	LockKeyhole,
	MessageCircle,
	RefreshCw,
	Settings2,
	Share2,
	Users,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useMe } from "@/stores/users";
import { EnvironmentSwitcher } from "./EnvironmentSwitcher";
import { DevicesSection } from "./settings/DevicesSection";
import { PeopleSection } from "./settings/PeopleSection";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";

// Shared text is inert. Developer renderers can open local files and load resources.
function Messages({ messages, personal = false }: { messages: SharedMessage[]; personal?: boolean }) {
	const { t } = useTranslation();
	return (
		<div className="space-y-6">
			{messages.map(({ role, text }, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: immutable display-only rows have no component state.
				<div key={index} className={cn("flex flex-col gap-1.5", role === "user" ? "items-end" : "items-start")}>
					<span className="text-xs font-medium text-muted-foreground">
						{t(role === "assistant" ? "collab.assistant" : personal ? "collab.you" : "collab.developer")}
					</span>
					<div
						className={cn(
							"max-w-full whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]",
							role === "user" && "rounded-2xl rounded-tr-md bg-primary/[.08] px-4 py-2.5 sm:max-w-[90%]",
						)}
					>
						{text}
					</div>
				</div>
			))}
		</div>
	);
}

export function ShareButton({ session }: { session: SessionSummary }) {
	const { t } = useTranslation();
	const enabled = useApp((s) => s.hasCapability("collaboration.roles"));
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [preview, setPreview] = useState<{ messages: SharedMessage[]; branch?: string }>();
	const shared = session.shared === true;
	useEffect(() => {
		if (!open || shared) return;
		let active = true;
		setPreview(undefined);
		getClient()
			.request("sessions.sharePreview", { sessionId: session.sessionId })
			.then((result) => {
				if (active) setPreview(result);
			})
			.catch((error) => {
				if (active) {
					toast.error(String(error));
					setOpen(false);
				}
			});
		return () => {
			active = false;
		};
	}, [open, session.sessionId, shared]);
	if (!enabled || session.archived || session.folderless || !session.messageCount) return null;
	async function change() {
		setBusy(true);
		try {
			await getClient().request("sessions.setShared", {
				sessionId: session.sessionId,
				shared: !shared,
				branch: preview?.branch,
			});
			await useApp.getState().refreshSessions();
			setOpen(false);
			toast.success(t(shared ? "collab.stopped" : "collab.shared"));
		} catch (error) {
			if (error instanceof AgentClientError && error.code === "conflict") {
				setOpen(false);
				setPreview(undefined);
				toast.error(t("collab.previewChanged"));
			} else toast.error(String(error));
		} finally {
			setBusy(false);
		}
	}
	const label = t(shared ? "collab.shared" : "collab.share");
	return (
		<>
			<Button
				variant="ghost"
				size="sm"
				className={cn("h-7 gap-1.5 px-2 text-xs", shared ? "bg-primary/10 text-primary" : "text-muted-foreground")}
				title={label}
				aria-label={label}
				onClick={() => setOpen(true)}
			>
				{shared ? <Users /> : <Share2 />}
				<span className="hidden @md/header:inline">{label}</span>
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>{t(shared ? "collab.stopTitle" : "collab.shareTitle")}</DialogTitle>
						<DialogDescription>{t(shared ? "collab.stopDetail" : "collab.shareDetail")}</DialogDescription>
					</DialogHeader>
					{!shared && (
						<div className="max-h-[40dvh] overflow-auto rounded-xl border p-4">
							<div className="mb-3 break-words text-sm font-semibold">
								{session.name || session.firstMessage.slice(0, 90)}
							</div>
							{preview ? <Messages messages={preview.messages} /> : <Loader2 className="size-4 animate-spin" />}
						</div>
					)}
					<DialogFooter>
						<Button variant="outline" onClick={() => setOpen(false)}>
							{t("common.cancel")}
						</Button>
						<Button
							disabled={busy || (!shared && !preview?.messages.length)}
							variant={shared ? "destructive" : "default"}
							onClick={change}
						>
							{t(shared ? "collab.stop" : "collab.start")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

export function MemberWorkspace() {
	const { t } = useTranslation();
	const me = useMe();
	const connection = useApp((s) => s.connection);
	const client = getClient();
	const sync = client.sync;
	const [list, setList] = useState<SharedConversation[]>();
	const [selected, select] = useState<string>();
	const [transcript, setTranscript] = useState<{ connection: typeof connection; detail: SharedTranscript }>();
	const detail = transcript?.connection === connection ? transcript?.detail : undefined;
	const [error, setError] = useState(false);
	const [account, setAccount] = useState(false);
	const [reading, setReading] = useState(false);
	const current = useRef(0);
	const requested = useRef<string | undefined>(undefined);
	const applyList = useCallback((sessions: SharedConversation[], fallback?: string) => {
		const id =
			sessions.find((s) => s.sessionId === requested.current)?.sessionId ??
			sessions.find((s) => s.sessionId === fallback)?.sessionId ??
			sessions[0]?.sessionId;
		setList(sessions);
		setError(false);
		if (requested.current !== id) {
			requested.current = id;
			setReading(false);
			setTranscript(undefined);
		}
		select(id);
		return id;
	}, []);
	const refresh = useCallback(async () => {
		if (client.connection !== connection) return;
		const seq = ++current.current;
		try {
			if (sync) {
				await sync.selectShared(requested.current ?? "");
				return;
			}
			const { sessions } = await client.request("collaboration.list", {});
			if (seq !== current.current) return;
			const id = applyList(sessions);
			if (!id) return;
			const detail = await client.request("collaboration.read", { sessionId: id });
			if (seq === current.current) setTranscript({ connection, detail });
		} catch {
			if (seq === current.current) {
				setError(true);
				setList([]);
				setTranscript(undefined);
			}
		}
	}, [applyList, client, connection, sync]);
	useEffect(() => {
		requested.current = undefined;
		if (sync) {
			const off = sync.onShared(({ sessions, detail, unavailable }) => {
				if (client.connection !== connection) return;
				// Keep the selection while its worker restarts. Other conversations remain selectable.
				if (unavailable && !detail && requested.current && !sessions.some((s) => s.sessionId === requested.current)) {
					current.current++;
					setList(sessions);
					setError(true);
					setTranscript(undefined);
					return;
				}
				const id = applyList(sessions, detail?.sessionId);
				// A prior selection can still arrive while the next conversation is opening.
				if (detail && detail.sessionId !== id) return;
				current.current++;
				setError(unavailable);
				setTranscript(detail ? { connection, detail } : undefined);
			});
			return () => {
				current.current++;
				off();
			};
		}
		void refresh();
		const off = client.onGlobalEvent((e) => {
			if (e.type === "shared_changed") void refresh();
		});
		window.addEventListener("focus", refresh);
		return () => {
			current.current++;
			off();
			window.removeEventListener("focus", refresh);
		};
	}, [applyList, client, connection, refresh, sync]);
	return (
		<div className="flex h-full w-full">
			<aside
				className={cn("flex w-full shrink-0 flex-col border-r bg-sidebar sm:w-[17rem]", reading && "max-sm:hidden")}
			>
				<div className="flex items-center justify-between px-4 pt-5 pb-4" data-tauri-drag-region="deep">
					<h1 className="flex items-center gap-2 text-sm font-semibold">
						<Users className="size-4 text-primary" />
						{t("collab.inbox")}
					</h1>
					<Button
						variant="ghost"
						size="icon-xs"
						title={t("collab.reload")}
						aria-label={t("collab.reload")}
						onClick={() => void refresh()}
					>
						<RefreshCw />
					</Button>
				</div>
				<nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2">
					{list?.map((item) => (
						<button
							type="button"
							key={item.sessionId}
							className={cn(
								"block w-full rounded-xl px-3 py-3 text-left hover:bg-foreground/[.04]",
								item.sessionId === selected && "bg-primary/[.08]",
							)}
							onClick={() => {
								if (selected !== item.sessionId || !detail) {
									requested.current = item.sessionId;
									// Keep the last value hidden by its id. A rapid A → B → A may coalesce to no change.
									select(item.sessionId);
									void refresh();
								}
								setReading(true);
							}}
						>
							<span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
								<span className="truncate">{item.project}</span>
								<span className="shrink-0">{t(item.canAsk ? "collab.ask" : "collab.view")}</span>
							</span>
							<span className="mt-1.5 block truncate text-sm font-medium">
								{item.title || t("common.untitledSession")}
							</span>
						</button>
					))}
					{list?.length === 0 && (
						<p className="p-3 text-sm leading-6 text-muted-foreground sm:hidden">
							{t(error ? "collab.unavailable" : "collab.empty")}
						</p>
					)}
				</nav>
				<button
					type="button"
					className="mx-2 flex items-center gap-3 rounded-xl p-3 text-left hover:bg-muted"
					onClick={() => setAccount(true)}
				>
					<span className="grid size-8 place-items-center rounded-full bg-primary/10 font-medium text-primary">
						{me?.name.slice(0, 1)}
					</span>
					<span className="min-w-0 flex-1 truncate text-sm">
						{me?.name}
						<span className="block text-xs text-muted-foreground">{t("collab.member")}</span>
					</span>
					<Settings2 className="size-4 text-muted-foreground" />
				</button>
				<div className="flex border-t px-5 py-3">
					<EnvironmentSwitcher />
				</div>
			</aside>
			<main className={cn("flex min-w-0 flex-1 flex-col", !reading && "max-sm:hidden")}>
				{detail && detail.sessionId === selected ? (
					<Reader
						key={detail.sessionId}
						data={detail}
						back={() => setReading(false)}
						refresh={sync ? undefined : refresh}
					/>
				) : (
					<div className="m-auto max-w-sm p-6 text-center text-sm text-muted-foreground">
						{error || list?.length === 0 ? (
							<>
								<MessageCircle className="mx-auto mb-3 size-7" />
								{t(error ? "collab.unavailable" : "collab.empty")}
							</>
						) : (
							<Loader2 className="size-5 animate-spin" />
						)}
						{reading && (
							<Button variant="ghost" onClick={() => setReading(false)}>
								{t("collab.inbox")}
							</Button>
						)}
					</div>
				)}
			</main>
			<Dialog open={account} onOpenChange={setAccount}>
				<DialogContent className="max-h-[85dvh] overflow-auto">
					<DialogHeader>
						<DialogTitle>{t("collab.account")}</DialogTitle>
					</DialogHeader>
					<PeopleSection />
					<DevicesSection />
				</DialogContent>
			</Dialog>
		</div>
	);
}

function Reader({ data, back, refresh }: { data: SharedTranscript; back: () => void; refresh?: () => Promise<void> }) {
	const { t } = useTranslation();
	const [privateMode, setPrivate] = useState(false);
	const [draft, setDraft] = useState("");
	const [waiting, setWaiting] = useState(false);
	const end = useRef<HTMLDivElement>(null);
	const personal = privateMode && data.canAsk;
	useEffect(() => {
		if (personal && data.answers.length) end.current?.scrollIntoView({ block: "end" });
	}, [personal, data.answers.length]);
	const ask = async () => {
		if (!draft.trim() || waiting || !personal) return;
		setWaiting(true);
		try {
			await getClient().request("collaboration.ask", { sessionId: data.sessionId, question: draft });
			setDraft("");
			await refresh?.();
		} catch {
			toast.error(t("collab.failed"));
			await refresh?.();
		} finally {
			setWaiting(false);
		}
	};
	return (
		<>
			<header className="flex h-14 shrink-0 items-center gap-2 border-b px-4" data-tauri-drag-region="deep">
				<Button className="sm:hidden" size="icon-xs" variant="ghost" onClick={back} aria-label={t("collab.inbox")}>
					<ChevronLeft />
				</Button>
				<h2 className="flex-1 truncate text-sm font-medium">{data.title || t("common.untitledSession")}</h2>
				{data.canAsk ? (
					<div className="flex rounded-lg bg-muted p-1">
						{[false, true].map((v) => (
							<button
								key={String(v)}
								type="button"
								aria-pressed={personal === v}
								className={cn(
									"rounded-md px-2 py-1 text-xs text-muted-foreground",
									personal === v && "bg-background font-medium text-foreground shadow-sm",
								)}
								onClick={() => setPrivate(v)}
							>
								{t(v ? "collab.private" : "collab.source")}
							</button>
						))}
					</div>
				) : (
					<span className="flex items-center gap-1 text-xs text-muted-foreground">
						<Eye className="size-3" />
						{t("collab.view")}
					</span>
				)}
			</header>
			<div key={String(personal)} className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto max-w-[46rem] px-5 py-8">
					{personal && (
						<div className="mb-6 flex items-start gap-2 rounded-xl bg-muted/60 p-3 text-xs leading-5 text-muted-foreground">
							<LockKeyhole className="mt-0.5 size-4 shrink-0" />
							{t("collab.qaHint")}
						</div>
					)}
					<Messages personal={personal} messages={personal ? data.answers : data.messages} />
					<div ref={end} />
				</div>
			</div>
			<footer className="mx-auto w-full max-w-[46rem] px-4 pb-5">
				{personal ? (
					<div>
						<div className="flex items-end gap-2 rounded-2xl border bg-background p-2 shadow-sm focus-within:border-primary/60">
							<Textarea
								className="max-h-40 min-h-12 resize-none border-0 shadow-none focus-visible:ring-0"
								aria-label={t("collab.prompt")}
								placeholder={t("collab.prompt")}
								value={draft}
								maxLength={4000}
								disabled={waiting}
								onChange={(e) => setDraft(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
										e.preventDefault();
										void ask();
									}
								}}
							/>
							<Button
								size="icon-sm"
								className="rounded-full"
								aria-label={t("collab.send")}
								disabled={waiting || !draft.trim()}
								onClick={ask}
							>
								{waiting ? <Loader2 className="animate-spin" /> : <ArrowUp />}
							</Button>
						</div>
						{data.answers.length > 0 && (
							<Button
								size="sm"
								variant="ghost"
								className="mt-1 text-xs text-muted-foreground"
								disabled={waiting}
								onClick={async () => {
									if (!window.confirm(t("collab.clearConfirm"))) return;
									try {
										await getClient().request("collaboration.clear", { sessionId: data.sessionId });
										await refresh?.();
									} catch {
										toast.error(t("collab.unavailable"));
									}
								}}
							>
								{t("collab.clear")}
							</Button>
						)}
					</div>
				) : (
					<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 px-4 py-3 text-xs text-muted-foreground">
						<span className="flex items-center gap-2">
							<Eye className="size-4" />
							{t("collab.readonly")}
						</span>
						{data.canAsk && (
							<Button size="sm" onClick={() => setPrivate(true)}>
								<MessageCircle />
								{t("collab.askHere")}
							</Button>
						)}
					</div>
				)}
			</footer>
		</>
	);
}
