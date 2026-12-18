import type { CompletionItem, SlashCommand, SubagentInfo } from "@argonium/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePluginMentionSuggestions } from "@/gui/adapters/composer";
import { t as translate } from "@/i18n";
import { ARGON_COMMANDS } from "@/lib/builtin-commands";
import { type ComposerEdit, editedText, mentionAtCursor, type Suggestion, textEdit } from "@/lib/composer-completion";
import { canMention, canRunExternal, instanceMention } from "@/lib/subagent-mentions";
import { isActiveSubagent, useAsyncSubagents } from "@/lib/subagents";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";

/** An `@` reference ending at the caret: `@path` or `@"path with spaces`, starting a word. */
function atReferenceBefore(textBeforeCursor: string): boolean {
	return /(?:^|[\s(["'])@(?:"[^"]*|[^\s"]*)$/.test(textBeforeCursor);
}

/** `/name rest` → { name, args } when the text is a slash command; args undefined while typing the name. */
function parseCommand(text: string): { name: string; args: string | undefined } | undefined {
	const match = /^\/(\S*)(?:\s([\s\S]*))?$/.exec(text);
	if (!match) return undefined;
	return { name: match[1] ?? "", args: match[2] };
}

function rankCommands(commands: SlashCommand[], query: string): SlashCommand[] {
	const q = query.toLowerCase();
	const scored: { command: SlashCommand; score: number }[] = [];
	for (const command of commands) {
		const name = command.name.toLowerCase();
		// Skills are addressed as skill:<name>; let "/foo" find "skill:foo" too.
		const bare = name.startsWith("skill:") ? name.slice(6) : name;
		let score: number;
		if (!q) score = command.source === "skill" ? 2 : 0;
		else if (name.startsWith(q) || bare.startsWith(q)) score = 0;
		else if (name.includes(q)) score = 1;
		else if (command.description?.toLowerCase().includes(q)) score = 3;
		else continue;
		scored.push({ command, score });
	}
	return scored.sort((a, b) => a.score - b.score || a.command.name.localeCompare(b.command.name)).map((s) => s.command);
}

/**
 * Suggestions for the composer text: command names while typing `/name`, then argument completions
 * from the backend for commands that offer them. Commands are fetched when a `/` is typed, so newly
 * loaded extensions show up without a refresh.
 */
export function useSlashCompletion(sessionId: string, text: string, cursor: number = text.length) {
	const { t } = useTranslation();
	const [extensionCommands, setCommands] = useState<SlashCommand[]>([]);
	const extensionNames = useMemo(
		() => new Set(extensionCommands.filter((c) => c.source === "extension").map((c) => c.name)),
		[extensionCommands],
	);
	// Built-ins Argon handles itself, unless an extension overrides the name.
	const commands = useMemo<SlashCommand[]>(
		() => [
			...extensionCommands,
			...ARGON_COMMANDS.filter((name) => !extensionNames.has(name)).map((name) => ({
				name,
				description: t(`commands.${name}`),
				source: "extension" as const,
				origin: "argon",
				completesArguments: false,
			})),
		],
		[extensionCommands, extensionNames, t],
	);
	const [argItems, setArgItems] = useState<{ forText: string; items: CompletionItem[] }>();
	const [dismissedFor, setDismissedFor] = useState<string>();
	const [fileResult, setFileResult] = useState<{
		forKey: string;
		prefix: string;
		items: (CompletionItem & { isDirectory: boolean })[];
	}>();
	const textBeforeCursor = text.slice(0, cursor);
	const fileKey = `${cursor}:${text}`;
	const wantsFiles = atReferenceBefore(textBeforeCursor);
	useEffect(() => {
		if (!wantsFiles) return;
		const timer = setTimeout(() => {
			getClient()
				.request("sessions.completeFile", { sessionId, textBeforeCursor })
				.then((result) => setFileResult(result ? { forKey: fileKey, ...result } : undefined))
				.catch(() => setFileResult(undefined));
		}, 100);
		return () => clearTimeout(timer);
	}, [wantsFiles, sessionId, textBeforeCursor, fileKey]);
	const mentions = useMentionSuggestions(sessionId, text, cursor);
	const pluginMentions = usePluginMentionSuggestions(sessionId, text, cursor);
	const parsed = parseCommand(text);
	const typingCommand = parsed !== undefined;
	const skills = useApp((s) => s.sessionStates[sessionId]?.skills);

	// A header toggle can change the available /skill commands while the composer still contains a slash.
	// biome-ignore lint/correctness/useExhaustiveDependencies: skill changes invalidate command discovery
	useEffect(() => {
		if (!typingCommand) return;
		let active = true;
		getClient()
			.request("sessions.commands", { sessionId })
			.then((result) => {
				if (active) setCommands(result.commands);
			})
			.catch(() => {
				if (active) setCommands([]);
			});
		return () => {
			active = false;
		};
	}, [typingCommand, sessionId, skills]);

	// The caret is in the command name although arguments follow (e.g. "/ draft" from the composer's "+" menu):
	// complete the name only and keep the arguments.
	const nameEnd = parsed ? 1 + parsed.name.length : 0;
	const editingName = parsed?.args !== undefined && cursor >= 1 && cursor <= nameEnd;
	const command = parsed?.args !== undefined && !editingName ? commands.find((c) => c.name === parsed.name) : undefined;
	const wantsArgs = command?.completesArguments === true && parsed?.args !== undefined;
	useEffect(() => {
		if (!wantsArgs || !command || parsed?.args === undefined) return;
		const forText = text;
		const timer = setTimeout(() => {
			getClient()
				.request("sessions.completeCommand", { sessionId, name: command.name, argumentPrefix: parsed.args ?? "" })
				.then((result) => setArgItems({ forText, items: result.items }))
				.catch(() => setArgItems({ forText, items: [] }));
		}, 80);
		return () => clearTimeout(timer);
	}, [wantsArgs, command, parsed?.args, sessionId, text]);

	const suggestions = useMemo<Suggestion[]>(() => {
		if (wantsFiles) {
			if (fileResult?.forKey !== fileKey || !textBeforeCursor.endsWith(fileResult.prefix))
				return [...mentions, ...pluginMentions];
			const start = cursor - fileResult.prefix.length;
			const files = fileResult.items.map((item) => {
				// Like pi's editor: a space after files, none after directories so completion can continue.
				const inserted = item.value + (item.isDirectory ? "" : " ");
				return {
					key: item.value,
					label: item.label,
					description: item.description,
					kind: "file" as const,
					edit: textEdit(start, cursor, inserted, item.isDirectory && item.value.endsWith('"') ? -1 : 0),
				};
			});
			return [...mentions, ...pluginMentions, ...files];
		}
		if (!parsed) return [];
		if (editingName) {
			return rankCommands(commands, text.slice(1, cursor))
				.slice(0, 50)
				.map((c) => ({
					key: c.name,
					label: `/${c.name}`,
					description: c.description,
					badge: c.source === "extension" ? c.origin : c.source,
					kind: "command" as const,
					// Take the space after the name too, so the caret lands in the arguments as after a normal pick.
					edit: textEdit(0, nameEnd + 1, `/${c.name} `),
				}));
		}
		if (parsed.args === undefined) {
			return rankCommands(commands, parsed.name)
				.slice(0, 50)
				.map((c) => ({
					key: c.name,
					label: `/${c.name}`,
					description: c.description,
					badge: c.source === "extension" ? c.origin : c.source,
					kind: "command" as const,
					edit: textEdit(0, text.length, `/${c.name} `),
				}));
		}
		if (!command || argItems?.forText !== text) return [];
		return argItems.items.map((item) => ({
			key: item.value,
			label: item.label,
			description: item.description,
			kind: "argument" as const,
			edit: textEdit(0, text.length, `/${command.name} ${item.value}`),
		}));
	}, [
		parsed,
		editingName,
		nameEnd,
		commands,
		command,
		argItems,
		text,
		textBeforeCursor,
		wantsFiles,
		fileResult,
		fileKey,
		cursor,
		mentions,
		pluginMentions,
	]);

	const open = suggestions.length > 0 && dismissedFor !== fileKey;
	const dismiss = (edit?: ComposerEdit) =>
		setDismissedFor(edit ? `${edit.selection.anchor}:${editedText(text, edit)}` : fileKey);
	return { suggestions: open ? suggestions : [], dismiss, extensionNames };
}

/**
 * `@name` at the start of the message reaches a subagent (background subagents only): this session's
 * subagents by name first (active ones before finished), then the agent types a mention can start.
 */
function useMentionSuggestions(sessionId: string, text: string, cursor: number): Suggestion[] {
	const asyncSubagents = useAsyncSubagents();
	const eligible = useApp(
		(s) =>
			canMention(s.sessionStates[sessionId]) &&
			s.connection?.status === "connected" &&
			s.connection.capabilities.includes("subagents.mention") &&
			!s.syncingSessions[sessionId] &&
			!s.unloadedSessions[sessionId],
	);
	const match = useMemo(() => mentionAtCursor(text, cursor), [text, cursor]);
	const wanted = asyncSubagents && eligible && !!match?.atStart;
	const externalAllowed = useApp((s) => canRunExternal(s.sessionStates[sessionId]));
	const records = useApp((s) => s.sessionStates[sessionId]?.subagents);
	const cwd = useApp((s) => s.sessionStates[sessionId]?.cwd);
	const [types, setTypes] = useState<{ sessionId: string; agents: SubagentInfo[] }>();
	useEffect(() => {
		if (!wanted) return;
		let cancelled = false;
		getClient()
			.request("subagents.list", { cwd, enabledOnly: true })
			.then(({ agents }) => {
				if (!cancelled) setTypes({ sessionId, agents });
			})
			.catch(() => {
				if (!cancelled) setTypes({ sessionId, agents: [] });
			});
		return () => {
			cancelled = true;
		};
	}, [wanted, cwd, sessionId]);
	return useMemo(() => {
		if (!wanted || !match) return [];
		const query = match.query.toLowerCase();
		const matches = (name: string) => name.toLowerCase().startsWith(query);
		const seen = new Set<string>();
		const out: Suggestion[] = [];
		const agents = types?.sessionId === sessionId ? types.agents : [];
		const names = new Set(agents.map((agent) => agent.name.toLowerCase()));
		const ordered = [...(records ?? [])].sort(
			(a, b) => Number(isActiveSubagent(b.status)) - Number(isActiveSubagent(a.status)) || b.createdAt - a.createdAt,
		);
		for (const record of ordered) {
			if (
				record.external &&
				(!externalAllowed ||
					isActiveSubagent(record.status) ||
					!record.external.resumable ||
					!agents.some((type) => type.name === record.agent && type.transport === record.external?.transport))
			)
				continue;
			const handle = instanceMention(record, names);
			const key = handle.toLowerCase();
			if (seen.has(key) || (!matches(handle) && !matches(record.handle))) continue;
			seen.add(key);
			out.push({
				key: `subagent:${record.id}`,
				label: `@${handle}`,
				description: handle === record.handle ? record.description : `${record.handle} · ${record.description}`,
				badge: translate(`subagents.status.${record.status}`),
				kind: "mention",
				edit: match.edit(handle),
			});
		}
		for (const agent of agents) {
			if (agent.transport && !externalAllowed) continue;
			const key = agent.name.toLowerCase();
			if (seen.has(key) || !matches(agent.name)) continue;
			seen.add(key);
			out.push({
				key: `agent:${agent.name}`,
				label: `@${agent.name}`,
				description: agent.transport
					? translate("subagents.externalHint", { agent: agent.displayName ?? agent.name })
					: agent.description,
				badge: agent.transport?.toUpperCase() ?? translate("subagents.newSubagent"),
				kind: "mention",
				edit: match.edit(agent.name),
			});
		}
		return out.slice(0, 20);
	}, [wanted, match, records, types, sessionId, externalAllowed]);
}

export function SlashCompletionMenu({
	suggestions,
	activeIndex,
	onHover,
	onPick,
}: {
	suggestions: Suggestion[];
	activeIndex: number;
	onHover: (index: number) => void;
	onPick: (suggestion: Suggestion) => void;
}) {
	const listRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
	}, [activeIndex]);
	if (suggestions.length === 0) return null;
	return (
		<div
			ref={listRef}
			role="listbox"
			className="absolute inset-x-0 bottom-full mb-2 max-h-72 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
		>
			{suggestions.map((s, i) => (
				<div
					key={s.key}
					role="option"
					tabIndex={-1}
					aria-selected={i === activeIndex}
					data-index={i}
					onMouseEnter={() => onHover(i)}
					onMouseDown={(e) => {
						// Keep focus in the textarea.
						e.preventDefault();
						onPick(s);
					}}
					className={cn(
						"flex cursor-pointer items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-sm",
						i === activeIndex && "bg-accent text-accent-foreground",
					)}
				>
					<span className="shrink-0 font-mono">{s.label}</span>
					{s.description && <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.description}</span>}
					{s.badge && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{s.badge}</span>}
				</div>
			))}
		</div>
	);
}
