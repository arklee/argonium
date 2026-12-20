import { randomUUID } from "expo-crypto";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import Code2 from "lucide-react-native/icons/code-2";
import Menu from "lucide-react-native/icons/menu";
import Play from "lucide-react-native/icons/play";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Square from "lucide-react-native/icons/square";
import SquarePen from "lucide-react-native/icons/square-pen";
import { useMemo, useRef, useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	Keyboard,
	Platform,
	Pressable,
	ScrollView,
	Text,
	TextInput,
	View,
} from "react-native";
import type { Demo } from "./demo";
import { Bubble, Code } from "./Message";
import { ModelPicker } from "./ModelPicker";
import { findModel, Remote } from "./remote";
import { IconButton, Mark, ui, usePalette } from "./theme";
import { basename, commandFor, type Message, messages, progress } from "./thread";
import { ProgressCard, WorkProgress } from "./WorkProgress";

export function Chat({
	id,
	source,
	menu,
	create,
}: {
	id: string;
	source: Demo | Remote;
	menu: () => void;
	create: () => void;
}) {
	const c = usePalette();
	const session = source.get(id);
	const remote = source instanceof Remote;
	const list = useRef<FlatList<Message>>(null);
	const follow = useRef(true);
	const [below, setBelow] = useState(false);
	const [busy, setBusy] = useState(false);
	const lock = useRef(false);
	const [draft, setDraft] = useState(source.drafts.get(id) ?? "");
	const [error, setError] = useState("");
	const items = session?.items;
	const tools = session?.tools;
	const lastRunOutcome = session?.lastRunOutcome;
	const status = session?.status;
	const extensionStates = session?.extensionStates;
	const rows = useMemo(
		() => (items ? messages({ items, tools, lastRunOutcome, status, extensionStates }) : []),
		[items, tools, lastRunOutcome, status, extensionStates],
	);
	const running = status === "running";
	const prompt = session?.pendingInteractions[0];
	const command = prompt && commandFor(prompt);
	const activity = session && progress(session);
	const ready = !!session && (!remote || source.ready(id));
	const model = remote ? findModel(source.models, session?.model) : undefined;
	const canSend = !remote || !!model;
	const write = (value: string) => {
		if (value) source.drafts.set(id, value);
		else source.drafts.delete(id);
		setDraft(value);
		setError("");
	};
	const bottom = () => {
		follow.current = true;
		setBelow(false);
		list.current?.scrollToEnd({ animated: false });
	};
	const run = async (action: () => unknown) => {
		if (lock.current || !ready) return;
		lock.current = true;
		setBusy(true);
		setError("");
		try {
			await action();
		} catch {
			setError("操作未确认，请先核对会话状态。");
		} finally {
			lock.current = false;
			setBusy(false);
		}
	};
	const send = (text: string) =>
		run(async () => {
			if (!canSend || !text.trim() || running || prompt) return;
			bottom();
			if (remote) await source.send(id, text.trim(), randomUUID());
			else source.send(id, text.trim());
			if (source.drafts.get(id) === text) write("");
		});
	const decide = (allow: boolean) =>
		run(() => {
			if (!prompt) return;
			return remote ? source.respond(id, prompt, allow) : source.respond(id, prompt.id, allow);
		});
	const thread = source.list().find((s) => s.id === id);
	const subtitle =
		remote && source.connectionHint
			? source.connectionHint
			: !ready
				? session?.readOnly
					? "只读会话"
					: "连接或同步中"
				: `${session.folderless ? "无文件夹" : thread?.project || basename(session.cwd)} · ${remote ? source.name : "本地演示"}`;
	return (
		<>
			<View style={[ui.nav, { borderBottomWidth: 1, borderColor: c.line }]}>
				<IconButton label="会话列表" icon={Menu} press={menu} />
				<View style={[ui.grow, ui.center, { gap: 2 }]}>
					<Text numberOfLines={1} style={[ui.title, { color: c.ink }]}>
						{session?.name || thread?.title || "新对话"}
					</Text>
					<Text numberOfLines={1} style={[ui.fine, { color: c.muted }]}>
						{subtitle}
					</Text>
				</View>
				<IconButton
					label={remote ? "新建会话" : "新建演示会话"}
					icon={SquarePen}
					disabled={busy || (remote && !source.canCreate)}
					press={create}
				/>
			</View>
			<FlatList
				ref={list}
				style={ui.grow}
				data={rows}
				keyExtractor={(row) => row.id}
				keyboardDismissMode="on-drag"
				keyboardShouldPersistTaps="handled"
				contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 24, paddingBottom: 10 }}
				onScroll={(e) => {
					const { contentSize, contentOffset, layoutMeasurement } = e.nativeEvent;
					const close = contentSize.height - contentOffset.y - layoutMeasurement.height < 60;
					follow.current = close;
					setBelow(!close);
				}}
				onContentSizeChange={() => {
					if (follow.current) bottom();
				}}
				onLayout={() => {
					if (follow.current) bottom();
				}}
				ListEmptyComponent={
					<View style={[ui.center, { paddingTop: 64, gap: 12 }]}>
						<Mark />
						<Text style={[ui.title, { color: c.ink }]}>{session ? "今天想做什么？" : "会话不可用，请返回列表"}</Text>
					</View>
				}
				renderItem={({ item, index }) =>
					item.role === "todo" ? (
						<View style={{ marginBottom: 16 }}>
							<ProgressCard todo={item.todo} live={item.live} defaultExpanded={item.defaultExpanded} />
						</View>
					) : item.role === "change" ? (
						<View style={{ marginBottom: 16 }}>
							<Code text={item.text} language={item.path} closed change />
						</View>
					) : (
						<Bubble role={item.role} text={item.text} streaming={running && index === rows.length - 1} />
					)
				}
			/>
			<View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 10 }}>
				{below && (
					<View style={{ alignSelf: "center" }}>
						<IconButton label="回到最新消息" icon={ArrowDown} press={bottom} />
					</View>
				)}
				{error !== "" && (
					<Text accessibilityRole="alert" style={{ color: c.warning }}>
						{error}
					</Text>
				)}
				{remote && session && !prompt && (
					<>
						<WorkProgress key={id} session={session} draft={ready && !busy && !running && !draft ? write : undefined} />
						<ModelPicker source={source} session={session} current={model} disabled={!ready || busy || running} />
					</>
				)}
				{prompt ? (
					<View style={{ gap: 10, padding: 14, borderRadius: 18, backgroundColor: c.subtle }}>
						<View style={ui.row}>
							<ShieldCheck color={c.brand} size={18} />
							<Text style={{ color: c.ink, fontWeight: "600" }}>
								{command ? "允许运行这条命令吗？" : "需要你在电脑上处理"}
							</Text>
						</View>
						{command && (
							<>
								<ScrollView style={{ maxHeight: 135 }}>
									<Text selectable style={{ color: c.muted }}>
										{command.cwd || session?.cwd}
									</Text>
									<Text selectable style={[ui.body, { color: c.ink }]}>
										{command.command}
									</Text>
								</ScrollView>
								<View style={ui.row}>
									{[false, true].map((allow) => (
										<Pressable
											key={String(allow)}
											accessibilityRole="button"
											disabled={!ready || busy}
											onPress={() => decide(allow)}
											style={[
												ui.grow,
												ui.action,
												{ opacity: !ready || busy ? 0.5 : 1, backgroundColor: allow ? c.brand : c.paper },
											]}
										>
											<Text style={{ color: allow ? c.inverse : c.ink, fontWeight: "600" }}>
												{allow ? "允许一次" : "拒绝"}
											</Text>
										</Pressable>
									))}
								</View>
							</>
						)}
					</View>
				) : running ? (
					<View style={[ui.row, { paddingHorizontal: 8, minHeight: 30 }]}>
						<ActivityIndicator color={c.brand} />
						<Text accessibilityLiveRegion="polite" numberOfLines={1} style={[ui.grow, { color: c.muted }]}>
							{activity}
						</Text>
					</View>
				) : (
					!remote &&
					!draft && (
						<View style={[ui.row, { flexWrap: "wrap" }]}>
							{["看看代码", "再跑一次测试"].map((q, i) => {
								const Icon = i === 0 ? Code2 : Play;
								return (
									<Pressable
										key={q}
										accessibilityRole="button"
										onPress={() => send(q)}
										style={[
											ui.row,
											{ borderRadius: 22, borderWidth: 1, borderColor: c.line, minHeight: 44, paddingHorizontal: 13 },
										]}
									>
										<Icon size={16} color={c.brand} />
										<Text style={{ color: c.ink, fontSize: 14 }}>{q}</Text>
									</Pressable>
								);
							})}
						</View>
					)
				)}
				{!prompt && (
					<View
						style={[
							ui.row,
							{
								gap: 3,
								borderRadius: 26,
								backgroundColor: c.subtle,
								borderColor: c.line,
								borderWidth: 1,
								paddingLeft: 17,
								paddingRight: 4,
								paddingVertical: 4,
								alignItems: "flex-end",
							},
						]}
					>
						<TextInput
							accessibilityLabel="消息"
							style={[
								ui.grow,
								{ maxHeight: 132, minHeight: 44, fontSize: 16, lineHeight: 22, paddingVertical: 11, color: c.ink },
							]}
							placeholder={!remote ? "试试演示对话…" : canSend ? "发消息…" : "请先选择可用的编程模型"}
							placeholderTextColor={c.muted}
							value={draft}
							multiline
							numberOfLines={Platform.OS === "web" ? Math.min(5, draft.split("\n").length) : undefined}
							textAlignVertical="top"
							editable={ready && !busy}
							onChangeText={write}
						/>
						<IconButton
							label={running ? "停止" : "发送"}
							icon={running ? Square : ArrowUp}
							filled
							disabled={!ready || busy || (!running && (!draft.trim() || !canSend))}
							press={() => {
								Keyboard.dismiss();
								if (running) void run(() => source.stop(id));
								else void send(draft);
							}}
						/>
					</View>
				)}
			</View>
		</>
	);
}
