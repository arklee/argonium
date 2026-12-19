import { StatusBar } from "expo-status-bar";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Folder from "lucide-react-native/icons/folder";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Monitor from "lucide-react-native/icons/monitor";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Search from "lucide-react-native/icons/search";
import ShieldQuestion from "lucide-react-native/icons/shield-question";
import SquarePen from "lucide-react-native/icons/square-pen";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useReducer, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	AppState,
	BackHandler,
	FlatList,
	KeyboardAvoidingView,
	Platform,
	Pressable,
	SectionList,
	Text,
	TextInput,
	useWindowDimensions,
	View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Chat } from "./Chat";
import { Connect } from "./Connect";
import { Demo } from "./demo";
import { Remote, type Target } from "./remote";
import { forgetPairing } from "./storage";
import { IconButton, ui, usePalette } from "./theme";
import { basename, sections, type Thread } from "./thread";

function Projects({ source, back, done }: { source: Remote; back: () => void; done: (id: string) => void }) {
	const c = usePalette();
	const [creating, setCreating] = useState<Target>();
	const [error, setError] = useState("");
	async function create(target: Target) {
		if (creating || !source.canCreate) return;
		setCreating(target);
		try {
			done(await source.create(target));
		} catch {
			setCreating(undefined);
			setError("未能创建会话，请检查项目是否可用，再刷新重试。");
		}
	}
	useEffect(() => {
		const sub = BackHandler.addEventListener("hardwareBackPress", () => {
			if (!creating) back();
			return true;
		});
		return () => sub.remove();
	}, [creating, back]);
	const hint = source.connectionHint || error || source.projectError || source.error;
	const projects = source.projects;
	return (
		<>
			<View style={ui.nav}>
				<IconButton label="返回" icon={ChevronLeft} press={back} disabled={!!creating} />
				<Text style={[ui.title, { color: c.ink }]}>新建会话</Text>
				<IconButton
					label="刷新项目"
					icon={RefreshCw}
					disabled={!!creating}
					press={() => {
						setError("");
						source.resume();
					}}
				/>
			</View>
			<FlatList
				data={projects ?? []}
				keyExtractor={(p) => p.cwd}
				contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 20 }}
				ListHeaderComponent={
					<>
						{!!hint && (
							<Text accessibilityRole="alert" style={[ui.body, { color: c.warning }]}>
								{hint}
							</Text>
						)}
						{source.folderless && (
							<Pressable
								accessibilityRole="button"
								disabled={!!creating}
								onPress={() => create({ folderless: true })}
								style={[
									ui.row,
									{ padding: 16, borderRadius: 16, backgroundColor: c.subtle, gap: 14, marginVertical: 10 },
								]}
							>
								<MessageCircle size={20} color={c.brand} />
								<View style={ui.grow}>
									<Text style={[ui.body, { color: c.ink }]}>无文件夹对话</Text>
									<Text style={[ui.fine, { color: c.muted }]}>使用电脑上的独立工作目录</Text>
								</View>
								{creating && "folderless" in creating ? (
									<ActivityIndicator color={c.brand} />
								) : (
									<ChevronRight size={18} color={c.muted} />
								)}
							</Pressable>
						)}
						<Text style={[ui.fine, { color: c.muted, marginTop: 18, marginBottom: 6 }]}>选择电脑上的项目</Text>
					</>
				}
				ListEmptyComponent={
					!hint ? (
						projects ? (
							<Text style={[ui.body, { color: c.muted }]}>还没有可用项目，请先在电脑上添加。</Text>
						) : (
							<ActivityIndicator color={c.brand} />
						)
					) : undefined
				}
				renderItem={({ item }) => (
					<Pressable
						accessibilityRole="button"
						disabled={!!creating || !source.canCreate}
						onPress={() => create({ cwd: item.cwd })}
						style={({ pressed }) => [
							ui.row,
							{ gap: 14, paddingVertical: 16, opacity: pressed ? 0.5 : 1, borderBottomWidth: 1, borderColor: c.line },
						]}
					>
						<Folder size={20} color={c.brand} />
						<View style={ui.grow}>
							<Text style={[ui.body, { color: c.ink }]}>{item.name || basename(item.cwd)}</Text>
							<Text style={[ui.fine, { color: c.muted }]}>{item.cwd}</Text>
						</View>
						{creating && "cwd" in creating && creating.cwd === item.cwd ? (
							<ActivityIndicator color={c.brand} />
						) : (
							<ChevronRight size={18} color={c.muted} />
						)}
					</Pressable>
				)}
			/>
		</>
	);
}

type Page = "chat" | "list" | "fromList" | "fromChat";

function Phone({ source, exit }: { source: Demo | Remote; exit: (notice: string) => void }) {
	const c = usePalette();
	const remote = source instanceof Remote;
	const [id, setId] = useState(remote ? "" : "search");
	const [page, setPage] = useState<Page>(remote ? "list" : "chat");
	const [opening, setOpening] = useState("");
	const [error, setError] = useState("");
	const [query, setQuery] = useState("");
	const [, refresh] = useReducer((value: number) => value + 1, 0);
	useEffect(() => {
		source.onChange = refresh;
		refresh();
		const listener = AppState.addEventListener("change", (s) => {
			if (remote && s === "active") source.resume();
		});
		return () => {
			listener.remove();
			source.onChange = () => {};
		};
	}, [source, remote]);
	const revoked = remote && source.revoked;
	const blocked = remote && (source.status === "failed" || source.member);
	useEffect(() => {
		if (blocked) {
			setId("");
			setPage("list");
			setQuery("");
			setError("");
		}
		if (revoked) exit("配对已失效，请在电脑上生成新的配对码。");
	}, [blocked, revoked, exit]);
	useEffect(() => {
		if (page !== "chat") return;
		const sub = BackHandler.addEventListener("hardwareBackPress", () => {
			setPage("list");
			if (remote) void source.refresh();
			return true;
		});
		return () => sub.remove();
	}, [page, source, remote]);
	const menu = () => {
		setPage("list");
		setError("");
		if (remote) void source.refresh();
	};
	const chat = (next: string) => {
		setId(next);
		setPage("chat");
		setQuery("");
		setError("");
	};
	const create = () => {
		if (!remote) return chat(source.create());
		setPage(page === "chat" ? "fromChat" : "fromList");
		source.resume();
	};
	async function open(next: string) {
		if (opening) return;
		setOpening(next);
		setError("");
		try {
			if (remote) await source.open(next);
			chat(next);
		} catch {
			setError("暂时无法打开此会话，请刷新后重试。");
		} finally {
			setOpening("");
		}
	}
	const leave = () => {
		if (!remote || Platform.OS === "web" || source.status === "failed") return exit("");
		Alert.alert("断开并忘记此电脑？", "手机会清除连接和草稿，电脑上的任务仍将继续。再次连接需要新的配对码。", [
			{ text: "取消", style: "cancel" },
			{ text: "忘记此电脑", style: "destructive", onPress: () => exit("") },
		]);
	};
	if (!blocked && remote && (page === "fromList" || page === "fromChat"))
		return <Projects source={source} back={() => setPage(page === "fromChat" ? "chat" : "list")} done={chat} />;
	if (!blocked && page === "chat") return <Chat key={id} id={id} source={source} menu={menu} create={create} />;
	const list = source.list();
	const hint = remote ? source.connectionHint || source.error || error : "";
	const disabled = !!opening || (remote && !source.canCreate);
	return (
		<>
			<View style={ui.nav}>
				{id && !blocked ? (
					<IconButton label="返回对话" icon={X} press={() => setPage("chat")} disabled={!!opening} />
				) : remote ? (
					<IconButton label="刷新" icon={RefreshCw} press={() => source.resume()} disabled={!!opening || blocked} />
				) : (
					<View style={{ width: 44 }} />
				)}
				<Text numberOfLines={1} style={[ui.title, { color: c.ink, flexShrink: 1 }]}>
					{remote ? source.name : "本地演示"}
				</Text>
				<IconButton label={remote ? "新建会话" : "新建演示会话"} icon={SquarePen} disabled={disabled} press={create} />
			</View>
			<View style={{ paddingHorizontal: 20, paddingBottom: 12, gap: 12 }}>
				<View style={ui.row}>
					<Text style={[ui.grow, { color: c.ink, fontWeight: "600", fontSize: 26 }]}>会话</Text>
					{remote && !!id && !blocked && (
						<IconButton label="刷新" icon={RefreshCw} press={() => source.resume()} disabled={!!opening} />
					)}
				</View>
				{remote && !blocked && (
					<View style={[ui.row, { backgroundColor: c.subtle, paddingHorizontal: 14, borderRadius: 14 }]}>
						<Search size={17} color={c.muted} />
						<TextInput
							accessibilityLabel="搜索会话"
							placeholder="搜索会话或项目"
							value={query}
							onChangeText={setQuery}
							placeholderTextColor={c.muted}
							autoCorrect={false}
							autoCapitalize="none"
							style={[ui.grow, { minHeight: 44, fontSize: 16, color: c.ink }]}
						/>
						{!!query && <IconButton label="清空搜索" icon={X} press={() => setQuery("")} />}
					</View>
				)}
				{!!hint && <Text style={[ui.body, { color: c.muted }]}>{hint}</Text>}
			</View>
			<SectionList<Thread>
				style={ui.grow}
				contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 12 }}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
				sections={sections(list, query)}
				keyExtractor={(s) => s.id}
				ListEmptyComponent={
					!hint && remote ? (
						<View style={[ui.center, { paddingVertical: 40, gap: 14 }]}>
							{!source.projects && !source.projectError ? (
								<ActivityIndicator color={c.brand} />
							) : (
								<Text style={[ui.body, { color: c.muted }]}>{query.trim() ? "没有匹配的会话" : "还没有会话"}</Text>
							)}
							{!query.trim() && (
								<Pressable
									accessibilityRole="button"
									style={[ui.action, { backgroundColor: c.brand }]}
									onPress={create}
								>
									<Text style={{ color: c.inverse, fontWeight: "600" }}>新建会话</Text>
								</Pressable>
							)}
						</View>
					) : undefined
				}
				renderSectionHeader={({ section }) => (
					<Text style={[ui.fine, { backgroundColor: c.paper, color: c.muted, paddingVertical: 8 }]}>
						{section.title}
					</Text>
				)}
				renderItem={({ item: s }) => (
					<Pressable
						accessibilityRole="button"
						onPress={() => open(s.id)}
						disabled={disabled}
						style={({ pressed }) => [
							ui.row,
							{ gap: 13, paddingVertical: 14, opacity: pressed ? 0.5 : 1, borderBottomWidth: 1, borderColor: c.line },
						]}
					>
						{s.waiting ? (
							<ShieldQuestion size={20} color={c.brand} />
						) : (
							<MessageCircle size={20} color={s.running ? c.brand : c.muted} />
						)}
						<View style={ui.grow}>
							<Text numberOfLines={1} style={[ui.body, { color: c.ink, fontWeight: "500" }]}>
								{source.drafts.get(s.id)?.trim() ? "草稿 · " : ""}
								{s.title}
							</Text>
							<Text numberOfLines={1} style={[ui.fine, { color: c.muted }]}>
								{s.project}
							</Text>
						</View>
						{opening === s.id ? <ActivityIndicator color={c.brand} /> : <ChevronRight color={c.muted} size={18} />}
					</Pressable>
				)}
			/>
			<Pressable
				accessibilityRole="button"
				disabled={!!opening}
				style={[ui.row, ui.action, { margin: 16, backgroundColor: c.subtle }]}
				onPress={leave}
			>
				<Monitor size={18} color={c.brand} />
				<Text style={{ color: c.brand, fontWeight: "600" }}>
					{remote ? (Platform.OS === "web" ? "断开连接" : "断开并忘记此电脑") : "连接电脑"}
				</Text>
			</Pressable>
		</>
	);
}

export function App() {
	const c = usePalette();
	const [source, change] = useState<Demo | Remote | undefined>(() => (Platform.OS === "web" ? new Demo() : undefined));
	const [notice, setNotice] = useState("");
	useEffect(() => () => source?.dispose(), [source]);
	const exit = useCallback(
		async (message: string) => {
			if (source instanceof Remote && Platform.OS !== "web") {
				try {
					await forgetPairing();
				} catch {
					Alert.alert("未能清除连接", "请重试，或在电脑的设备管理中吊销此设备。");
					return;
				}
			}
			setNotice(message);
			change(undefined);
		},
		[source],
	);
	const { width, height } = useWindowDimensions();
	const preview = Platform.OS === "web" && width > 580 && height > 620;
	return (
		<SafeAreaProvider>
			<StatusBar style="auto" />
			<View style={[ui.grow, ui.center, { backgroundColor: c.canvas }]}>
				<SafeAreaView
					style={[
						{ backgroundColor: c.paper, width: "100%", height: "100%" },
						preview && {
							width: 410,
							height: Math.min(816, height - 48),
							borderRadius: 28,
							overflow: "hidden",
							borderWidth: 1,
							borderColor: c.line,
							paddingVertical: 5,
						},
					]}
				>
					<KeyboardAvoidingView style={ui.grow} behavior={Platform.OS === "ios" ? "padding" : undefined}>
						{source ? <Phone source={source} exit={exit} /> : <Connect done={change} notice={notice} />}
					</KeyboardAvoidingView>
				</SafeAreaView>
			</View>
		</SafeAreaProvider>
	);
}
