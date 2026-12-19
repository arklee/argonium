import type { SessionJob, SessionState } from "@argonium/shared";
import {
	ArrowDownToLine,
	ArrowUpRight,
	Bot,
	CheckCircle2,
	ChevronRight,
	CircleAlert,
	CircleStop,
	ListTodo,
	Loader2,
	ShieldAlert,
	Square,
	SquareTerminal,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { lazyFeature } from "@/components/lazyFeature";
import { DismissTask, useDockTasks } from "@/components/TaskDock";
import { formatDuration } from "@/lib/format";
import { isActiveSubagent, useNativeLinks } from "@/lib/subagents";
import { actionTitle } from "@/lib/transcript/tool-title";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { useTreeView } from "@/stores/tree-view";

const JobLog = lazyFeature(() => import("./JobLog").then((m) => m.JobLog));

export function openLog(sessionId: string, job: SessionJob) {
	useSidePanel.getState().selectTab({
		key: `job:${sessionId}:${job.id}`,
		slot: "jobs",
		job: { sessionId, id: job.id, title: job.command.trim().split("\n")[0]?.slice(0, 64) || job.id },
	});
}

const action =
	"inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50";

function Controls({ sessionId, job, compact = false }: { sessionId: string; job: SessionJob; compact?: boolean }) {
	const { t } = useTranslation();
	const [busy, setBusy] = useState(false);
	const enabled = useApp(
		(s) =>
			s.connection?.status === "connected" && !s.syncingSessions[sessionId] && !s.sessionStates[sessionId]?.readOnly,
	);
	if (job.status !== "running") return null;
	async function run(stop: boolean) {
		setBusy(true);
		try {
			if (stop)
				await getClient().request("sessions.stopProcess", { sessionId, processId: Number.parseInt(job.id, 16) });
			else await getClient().request("sessions.backgroundJob", { sessionId, jobId: job.id });
		} catch (error) {
			toast.error(String(error));
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			{!job.background && (
				<button
					type="button"
					className={action}
					disabled={!enabled || busy}
					title={t("jobs.detach")}
					aria-label={t("jobs.detach")}
					onClick={() => void run(false)}
				>
					<ArrowDownToLine className="size-3.5" />
					{!compact && t("jobs.detach")}
				</button>
			)}
			<button
				type="button"
				className={cn(action, "hover:text-destructive")}
				title={t("tools.stopProcess")}
				aria-label={t("tools.stopProcess")}
				disabled={!enabled || busy}
				onClick={() => void run(true)}
			>
				<Square className="size-3 fill-current" />
			</button>
		</>
	);
}

export function JobDock({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const { live, recent, dismiss } = useDockTasks(session.jobs ?? [], (job) => job.status === "running");
	if (!live.length && !recent.length) return null;
	const wider = live.filter(
		(j) =>
			j.permissionMode &&
			(session.permissionMode === "read-only"
				? j.permissionMode !== "read-only"
				: session.permissionMode === "workspace-write" && j.permissionMode === "full-access"),
	);
	const rows = [...wider, ...live.filter((job) => !wider.includes(job)), ...recent.reverse()];
	return (
		<div className="mb-2 overflow-hidden rounded-xl border bg-muted/30 text-xs">
			{wider.length > 0 && (
				<button
					type="button"
					className="flex w-full items-center gap-2 bg-amber-500/10 px-3 py-2 text-left font-medium text-amber-800 dark:text-amber-300"
					onClick={() => useSidePanel.getState().show("jobs")}
				>
					<ShieldAlert className="size-4 shrink-0" />
					<span role="status">{t("access.olderJobs", { count: wider.length })}</span>
					<ChevronRight className="ml-auto size-3.5 shrink-0" />
				</button>
			)}
			{!wider.length && rows.length > 1 && (
				<button
					type="button"
					className="flex w-full items-center gap-2 border-b px-2.5 py-1.5 text-muted-foreground hover:text-foreground"
					onClick={() => useSidePanel.getState().show("jobs")}
				>
					<ListTodo className="size-3.5" />
					{t("jobs.title")} · {t("jobs.commands", { count: rows.length })}
					<ChevronRight className="ml-auto size-3.5" />
				</button>
			)}
			<div className="max-h-[min(7rem,16dvh)] divide-y overflow-y-auto overscroll-contain">
				{rows.map((job) => {
					const elevated = wider.includes(job);
					const tool = job.toolCallId ? session.tools[job.toolCallId] : undefined;
					const title = elevated
						? job.command
						: actionTitle({ kind: "shell", title: "bash", command: job.command }, tool?.args, "bash", t);
					return (
						<div key={job.id} className="flex min-h-9 items-center pr-1">
							<button
								type="button"
								className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left hover:bg-muted"
								title={job.command}
								onClick={() => openLog(session.sessionId, job)}
							>
								<JobIcon job={job} />
								<span className="min-w-0 flex-1 truncate" dir="auto">
									{title}
								</span>
								{elevated && (
									<span className="shrink-0 text-amber-700 dark:text-amber-300">
										{t(job.permissionMode === "full-access" ? "chat.fullAccess" : "chat.workspaceWrite")}
									</span>
								)}
								<JobStatus job={job} compact />
								<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
							</button>
							{job.status === "running" ? (
								<Controls sessionId={session.sessionId} job={job} compact />
							) : (
								<DismissTask onClick={() => dismiss(job.id)} />
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

function JobIcon({ job }: { job: SessionJob }) {
	const Icon = { running: Loader2, exited: CheckCircle2, failed: CircleAlert, stopped: CircleStop }[job.status];
	return (
		<Icon
			className={cn(
				"size-3.5 shrink-0 text-muted-foreground",
				job.status === "running" && "motion-safe:animate-spin text-primary",
				job.status === "failed" && "text-destructive",
				job.status === "exited" && "text-emerald-600 dark:text-emerald-400",
			)}
		/>
	);
}

function JobStatus({ job, compact, detail }: { job: SessionJob; compact?: boolean; detail?: boolean }) {
	const { t } = useTranslation();
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (job.endedAt !== undefined) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [job.endedAt]);
	return (
		<span
			className={cn(
				"flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground",
				job.status === "failed" && "text-destructive",
			)}
		>
			{job.status === "running" ? t(job.background ? "jobs.background" : "jobs.foreground") : t(`jobs.${job.status}`)}
			{job.tty && !compact && <span className="font-mono">PTY</span>}
			{job.exitCode !== undefined && detail && <span>{t("tools.processExit", { code: String(job.exitCode) })}</span>}
			<span className={cn("tabular-nums", compact && "@max-md/panels:hidden")}>
				{formatDuration(Math.max(0, (job.endedAt ?? now) - job.startedAt))}
			</span>
		</span>
	);
}

function JobDetail({ session, job }: { session: SessionState; job: SessionJob }) {
	const { t } = useTranslation();
	const original =
		job.toolCallId &&
		session.items.find(
			(item) =>
				item.kind === "assistant" &&
				item.blocks.some(
					(b) =>
						b.type === "toolCall" &&
						b.toolCallId === (session.tools[job.toolCallId!]?.parentToolCallId ?? job.toolCallId),
				),
		);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="space-y-2 border-b px-3 py-2.5">
				<div className="flex items-center gap-1">
					<button type="button" className={action} onClick={() => useSidePanel.getState().show("jobs")}>
						<ListTodo className="size-3.5" />
						{t("jobs.title")}
					</button>
					<span className="font-mono text-xs text-muted-foreground">#{job.id}</span>
					<span className="flex-1" />
					<Controls sessionId={session.sessionId} job={job} />
				</div>
				<pre className="max-h-28 select-text overflow-auto rounded-md bg-muted/60 p-2 font-mono text-xs break-all whitespace-pre-wrap">
					{job.command}
				</pre>
				<p className="select-text truncate text-xs text-muted-foreground" title={job.cwd}>
					{job.cwd}
				</p>
				<div className="flex flex-wrap items-center justify-between gap-1">
					<JobStatus job={job} detail />
					{original && (
						<button
							type="button"
							className={action}
							onClick={() => useTreeView.getState().requestScrollChat(session.sessionId, [original.id])}
						>
							{t("jobs.locate")}
							<ArrowUpRight className="size-3.5" />
						</button>
					)}
				</div>
				{job.error && <p className="text-xs text-destructive">{job.error}</p>}
			</div>
			<JobLog sessionId={session.sessionId} jobId={job.id} tty={job.tty} />
		</div>
	);
}

export function JobsPanel() {
	const { t } = useTranslation();
	const session = useApp((s) => (s.activeSessionId ? s.sessionStates[s.activeSessionId] : undefined));
	const detail = useSidePanel((s) => s.tabs.find((x) => x.key === s.selected)?.job);
	const links = useNativeLinks((s) => s.links);
	if (!session) return null;
	const jobs = session.jobs ?? [];
	if (detail) {
		const job = detail.sessionId === session.sessionId && jobs.find((j) => j.id === detail.id);
		return job ? (
			<JobDetail key={`${session.sessionId}:${job.id}`} session={session} job={job} />
		) : (
			<p className="p-4 text-sm text-muted-foreground">{t("jobs.gone")}</p>
		);
	}
	const active = jobs.filter((j) => j.status === "running");
	const recent = jobs.filter((j) => j.status !== "running").sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
	const agents = session.subagents?.filter((r) => isActiveSubagent(r.status) || r.delivery === "held") ?? [];
	const header = "flex items-center gap-2 px-2 py-2 text-xs font-medium text-muted-foreground";
	return (
		<div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
			{(session.subagents?.length ?? 0) > 0 && (
				<section>
					<button
						type="button"
						className={cn(header, "w-full rounded-lg hover:bg-muted")}
						onClick={() => useSidePanel.getState().show("subagents")}
					>
						<Bot className="size-4" />
						{t("sidePanel.subagents")} · {agents.length}
						<ChevronRight className="ml-auto size-3.5" />
					</button>
					{agents.map((r) => (
						<button
							key={r.id}
							type="button"
							className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted"
							onClick={() => links?.open(session.sessionId, r.id)}
						>
							<span className="truncate">@{r.handle}</span>
							<span className="ml-auto shrink-0 text-xs text-muted-foreground">
								{r.waitingApproval ? t("subagents.dock.waitingApproval") : t(`subagents.status.${r.status}`)}
							</span>
						</button>
					))}
				</section>
			)}
			{[active, recent].map(
				(group, index) =>
					group.length > 0 && (
						<section key={index === 0 ? "live" : "recent"}>
							<h3 className={header}>
								<SquareTerminal className="size-4" />
								{t(index === 0 ? "jobs.live" : "jobs.recent")} · {group.length}
							</h3>
							{group.map((job) => {
								return (
									<div key={job.id} className="flex items-center rounded-lg pr-1 hover:bg-muted/60">
										<button
											type="button"
											className="flex min-w-0 flex-1 items-start gap-2 px-2 py-2.5 text-left"
											onClick={() => openLog(session.sessionId, job)}
										>
											<JobIcon job={job} />
											<span className="min-w-0 space-y-1">
												<code title={job.command} className="block truncate text-[13px]">
													{job.command}
												</code>
												<JobStatus job={job} />
											</span>
										</button>
										<Controls sessionId={session.sessionId} job={job} compact />
									</div>
								);
							})}
						</section>
					),
			)}
			{!jobs.length && (
				<div className="flex flex-col items-center gap-2 p-6 text-center text-sm text-muted-foreground">
					<SquareTerminal className="size-6 opacity-60" />
					{t("jobs.empty")}
				</div>
			)}
		</div>
	);
}
