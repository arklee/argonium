import type { McpAction, McpExposure, McpServerStatus, McpStatus } from "@argonium/shared";
import { ChevronRight, Loader2, Plug } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { McpExposureSelect } from "@/components/McpExposureSelect";
import { toolbarButton } from "@/components/SessionControls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

type Tone = "ok" | "busy" | "attention" | "off";

function toneOf(server: McpServerStatus): Tone {
	switch (server.state) {
		case "connected":
			return "ok";
		case "disabled":
			return "off";
		case "failed":
			return "attention";
		default:
			return "busy";
	}
}

const STATE_LABELS = new Map<
	string,
	`mcp.${"connected" | "disabled" | "failed" | "starting" | "connecting" | "disconnected"}`
>([
	["connected", "mcp.connected"],
	["disabled", "mcp.disabled"],
	["failed", "mcp.failed"],
	["starting", "mcp.starting"],
	["connecting", "mcp.connecting"],
	["disconnected", "mcp.disconnected"],
]);

const DOT: Record<Tone, string> = {
	ok: "bg-emerald-500",
	busy: "bg-amber-500 animate-pulse",
	attention: "bg-red-500",
	off: "bg-muted-foreground/40",
};

function overallTone(mcp: McpStatus): Tone {
	const tones = mcp.servers.map(toneOf);
	if (mcp.configErrors.length > 0 || tones.includes("attention")) return "attention";
	if (tones.includes("busy")) return "busy";
	if (tones.includes("ok")) return "ok";
	return "off";
}

type Action = (server: string, action: McpAction | "exposure", exposure?: McpExposure) => Promise<void>;

function ServerRow({ server, mcpAction }: { server: McpServerStatus; mcpAction?: Action }) {
	const { t } = useTranslation();
	const [busy, setBusy] = useState<string>();
	const tone = toneOf(server);
	const stateLabel = STATE_LABELS.get(server.state);
	const run = async (action: Parameters<Action>[1], exposure?: McpExposure) => {
		setBusy(action);
		try {
			await mcpAction?.(server.name, action, exposure);
		} finally {
			setBusy(undefined);
		}
	};
	const action = (name: Parameters<Action>[1], label: string, variant: "outline" | "ghost" = "outline") => (
		<Button variant={variant} size="xs" disabled={!mcpAction || busy !== undefined} onClick={() => void run(name)}>
			{busy === name && <Loader2 className="animate-spin" />}
			{label}
		</Button>
	);
	const problem = server.state === "connected" ? server.message : (server.error ?? server.message);

	return (
		<div className="min-w-0 rounded-lg border p-3">
			<div className="flex items-center gap-2">
				<span className={cn("size-2 shrink-0 rounded-full", DOT[tone])} />
				<span className="min-w-0 truncate font-medium">{server.name}</span>
				<Badge variant={tone === "attention" ? "destructive" : "secondary"}>
					{stateLabel ? t(stateLabel) : server.state}
				</Badge>
				{server.state === "connected" && (
					<span className="text-xs text-muted-foreground">
						{t(server.hasResources ? "mcp.toolsWithResources" : "mcp.toolCount", { count: server.tools.length })}
					</span>
				)}
				<div className="flex-1" />
				<McpExposureSelect
					value={server.exposure}
					onChange={(v) => void run("exposure", v)}
					disabled={!mcpAction || busy !== undefined}
				/>
			</div>

			<div className="mt-1 truncate font-mono text-xs text-muted-foreground" title={server.transport}>
				{server.transport}
			</div>
			<div className="truncate text-xs text-muted-foreground" title={server.source}>
				{t(server.scope === "extension" ? "mcp.registeredBy" : "mcp.from", { source: server.source })}
			</div>

			{problem && (
				<pre className="mt-2 max-h-32 overflow-auto rounded-md bg-destructive/10 p-2 font-mono text-xs break-all whitespace-pre-wrap text-destructive">
					{problem}
				</pre>
			)}

			<div className="mt-2 flex flex-wrap items-center gap-1.5">
				{server.enabled && server.exposure !== "hidden" && action("reconnect", t("mcp.reconnect"))}
				{server.enabled ? action("disable", t("mcp.disable"), "ghost") : action("enable", t("mcp.enable"))}
			</div>

			{server.tools.length > 0 && (
				<Collapsible className="mt-2">
					<CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
						<ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
						{t("mcp.tools")}
					</CollapsibleTrigger>
					<CollapsibleContent className="overflow-hidden">
						<ul className="mt-1 space-y-1">
							{server.tools.map((tool) => (
								<li key={tool.name} className="text-xs">
									<span className="font-mono">{tool.name}</span>
									{tool.description && (
										<span className="text-muted-foreground"> — {tool.description.split("\n")[0]}</span>
									)}
								</li>
							))}
						</ul>
					</CollapsibleContent>
				</Collapsible>
			)}
		</div>
	);
}

// A bare /mcp opens only the matching mounted panel.
const openers = new Map<string, () => boolean>();

export function openMcpPanel(sessionId: string): boolean {
	return openers.get(sessionId)?.() ?? false;
}

export function McpPanel({
	mcp,
	sessionId,
	available,
	mcpAction,
	manage,
}: {
	mcp: McpStatus;
	sessionId: string;
	available(): boolean;
	mcpAction?: Action;
	manage?: () => void;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	useLayoutEffect(() => {
		const show = () => {
			if (!available()) return false;
			setOpen(true);
			return true;
		};
		openers.set(sessionId, show);
		return () => {
			if (openers.get(sessionId) === show) openers.delete(sessionId);
		};
	}, [sessionId, available]);
	const tone = overallTone(mcp);
	const enabled = mcp.servers.filter((s) => s.enabled).length;
	const notices = [
		...mcp.configErrors.map((e) => t("mcp.configError", { error: e })),
		...mcp.overridden.map((o) => t("mcp.overridden", { name: o })),
	];

	return (
		<>
			{mcp.servers.length === 0 ? (
				<Button
					variant="ghost"
					size="sm"
					className={toolbarButton}
					title={t("mcp.title")}
					onClick={() => setOpen(true)}
				>
					<span className="relative">
						<Plug />
						{tone !== "off" && <span className={cn("absolute -top-0.5 -right-0.5 size-1.5 rounded-full", DOT[tone])} />}
					</span>
					<span className="@max-xl/header:hidden">{t("mcp.title")}</span>
				</Button>
			) : (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className={toolbarButton}
							title={t("mcp.pickerTitle", { enabled, total: mcp.servers.length })}
						>
							<span className="relative">
								<Plug />
								{tone !== "off" && (
									<span className={cn("absolute -top-0.5 -right-0.5 size-1.5 rounded-full", DOT[tone])} />
								)}
							</span>
							<span className="@max-xl/header:hidden">{t("mcp.pickerLabel", { count: enabled })}</span>
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-72">
						<DropdownMenuLabel>{t("mcp.pickerHeading")}</DropdownMenuLabel>
						{mcp.servers.map((server) => {
							const label = STATE_LABELS.get(server.state);
							return (
								<DropdownMenuCheckboxItem
									key={server.name}
									checked={server.enabled}
									disabled={!mcpAction}
									// Keep the menu open to switch several servers.
									onSelect={(e) => {
										e.preventDefault();
										void mcpAction?.(server.name, server.enabled ? "disable" : "enable");
									}}
								>
									<span className={cn("size-1.5 shrink-0 rounded-full", DOT[toneOf(server)])} />
									<span className="min-w-0 flex-1 truncate">{server.name}</span>
									{server.enabled && label && server.state !== "connected" && (
										<span className="shrink-0 text-xs text-muted-foreground">{t(label)}</span>
									)}
								</DropdownMenuCheckboxItem>
							);
						})}
						<DropdownMenuSeparator />
						<p className="px-1.5 py-1 text-xs text-muted-foreground">{t("mcp.pickerNote")}</p>
						<DropdownMenuItem onSelect={() => setOpen(true)}>{t("mcp.details")}</DropdownMenuItem>
						{manage && <DropdownMenuItem onSelect={manage}>{t("mcp.manage")}</DropdownMenuItem>}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="max-h-[85vh] overflow-x-hidden overflow-y-auto sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>{t("mcp.title")}</DialogTitle>
						<DialogDescription>{t("mcp.description")}</DialogDescription>
					</DialogHeader>
					{notices.length > 0 && (
						<pre className="min-w-0 rounded-md bg-destructive/10 p-2 font-mono text-xs break-all whitespace-pre-wrap text-destructive">
							{notices.join("\n")}
						</pre>
					)}
					<div className="min-w-0 space-y-2">
						{!mcp.servers.length && <p className="text-sm text-muted-foreground">{t("settings.mcp.empty")}</p>}
						{mcp.servers.map((server) => (
							<ServerRow key={server.name} server={server} mcpAction={mcpAction} />
						))}
					</div>
					{manage && (
						<Button
							variant="outline"
							onClick={() => {
								setOpen(false);
								manage();
							}}
						>
							{t("mcp.manage")}
						</Button>
					)}
				</DialogContent>
			</Dialog>
		</>
	);
}
