import { StatusBar } from "expo-status-bar";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Monitor from "lucide-react-native/icons/monitor";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import ShieldQuestion from "lucide-react-native/icons/shield-question";
import SquarePen from "lucide-react-native/icons/square-pen";
import X from "lucide-react-native/icons/x";
import { type ComponentRef, useEffect, useReducer, useRef, useState } from "react";
import {
	ActivityIndicator,
	AppState,
	BackHandler,
	Keyboard,
	KeyboardAvoidingView,
	Platform,
	Pressable,
	ScrollView,
	Text,
	TextInput,
	useWindowDimensions,
	View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Chat } from "./Chat";
import { Demo } from "./demo";
import { pair, Remote } from "./remote";
import { IconButton, ui, usePalette } from "./theme";

function Connect({ back, done }: { back: () => void; done: (source: Remote) => void }) {
	const c = usePalette();
	const [url, setUrl] = useState("");
	const [code, setCode] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const pending = useRef<AbortController | null>(null);
	const pin = useRef<ComponentRef<typeof TextInput>>(null);
	useEffect(() => () => pending.current?.abort(), []);
	async function submit() {
		if (pending.current) return;
		// Clear the single-use code before iOS offers to save the secure field as a password.
		pin.current?.clear();
		setCode("");
		Keyboard.dismiss();
		const controller = new AbortController();
		pending.current = controller;
		const timer = setTimeout(() => controller.abort(), 12000);
		setBusy(true);
		setError("");
		try {
			done(await pair(url, code, controller.signal));
		} catch (e) {
			setCode(code);
			setError(
				controller.signal.aborted ? "连接超时，请检查网关地址。" : e instanceof Error ? e.message : "无法连接电脑",
			);
			setBusy(false);
		} finally {
			clearTimeout(timer);
			pending.current = null;
		}
	}
	return (
		<>
			<View style={ui.nav}>
				<IconButton label="返回列表" icon={ChevronLeft} press={back} />
			</View>
			<ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 22, gap: 16 }}>
				<Monitor size={32} color={c.brand} />
				<Text style={[ui.title, { fontSize: 24, color: c.ink }]}>连接电脑</Text>
				<Text style={{ color: c.muted, fontSize: 15, lineHeight: 24 }}>
					输入直连网关的 HTTPS 地址和一次性配对码。连接后，发送的消息会在电脑上执行真实任务。
				</Text>
				{["网关地址", "8 位配对码"].map((label, i) => (
					<TextInput
						key={label}
						ref={i ? pin : undefined}
						accessibilityLabel={label}
						placeholderTextColor={c.muted}
						placeholder={i ? label : "https://gateway.example.com"}
						style={{ backgroundColor: c.subtle, color: c.ink, borderRadius: 14, padding: 15, fontSize: 16 }}
						autoCapitalize={i ? "characters" : "none"}
						autoCorrect={false}
						autoComplete={i ? "one-time-code" : "url"}
						keyboardType={i ? "default" : "url"}
						secureTextEntry={!!i}
						value={i ? code : url}
						onChangeText={i ? setCode : setUrl}
						editable={!busy}
					/>
				))}
				{!!error && (
					<Text accessibilityRole="alert" style={{ color: c.warning }}>
						{error}
					</Text>
				)}
				<Pressable
					accessibilityRole="button"
					disabled={!url || !code || busy}
					onPress={submit}
					style={[ui.action, { backgroundColor: c.brand, opacity: !url || !code || busy ? 0.55 : 1 }]}
				>
					{busy ? (
						<ActivityIndicator color={c.inverse} />
					) : (
						<Text style={{ color: c.inverse, fontWeight: "600", fontSize: 16 }}>配对并连接</Text>
					)}
				</Pressable>
				<Text style={[ui.fine, { color: c.muted }]}>
					本次连接只保存在内存中。退出后需重新配对，可在电脑的设备管理中撤销此设备。
				</Text>
			</ScrollView>
		</>
	);
}

function Phone({ source, change }: { source: Demo | Remote; change: (s: Demo | Remote) => void }) {
	const c = usePalette();
	const remote = source instanceof Remote;
	const [id, setId] = useState(remote ? "" : "search");
	const [page, setPage] = useState<"chat" | "list" | "pair">(remote ? "list" : "chat");
	const [opening, setOpening] = useState("");
	const [error, setError] = useState("");
	const [drafts] = useState(() => new Map<string, string>());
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
	const menu = () => {
		setPage("list");
		if (remote) void source.refresh();
	};
	const create = () => {
		if (!remote) {
			setId(source.create());
			setPage("chat");
		}
	};
	useEffect(() => {
		const sub = BackHandler.addEventListener("hardwareBackPress", () => {
			if (page === "pair") setPage("list");
			else if (page === "chat") setPage("list");
			else return false;
			return true;
		});
		return () => sub.remove();
	}, [page]);
	async function open(next: string) {
		if (opening) return;
		setOpening(next);
		setError("");
		try {
			if (remote) await source.open(next);
			setId(next);
			setPage("chat");
		} catch {
			setError("暂时无法打开此会话，请刷新后重试。");
		} finally {
			setOpening("");
		}
	}
	if (page === "pair") return <Connect back={() => setPage("list")} done={change} />;
	if (page === "chat") return <Chat key={id} id={id} source={source} menu={menu} create={create} drafts={drafts} />;
	const list = source.list();
	const hint = remote
		? source.status === "failed"
			? "连接已失效，请断开后重新配对。"
			: source.status !== "connected"
				? "正在连接电脑…"
				: source.error || error || (!list.length ? "请先在电脑上开始一个会话。" : "")
		: "";
	return (
		<>
			<View style={ui.nav}>
				{id ? (
					<IconButton label="返回对话" icon={X} press={() => setPage("chat")} disabled={!!opening} />
				) : (
					<View style={{ width: 44 }} />
				)}
				<Text numberOfLines={1} style={[ui.title, { color: c.ink }]}>
					{remote ? source.name : "本地演示"}
				</Text>
				{remote ? (
					<IconButton label="刷新" icon={RefreshCw} press={() => source.resume()} />
				) : (
					<IconButton label="新建演示会话" icon={SquarePen} press={create} />
				)}
			</View>
			<ScrollView contentContainerStyle={{ paddingHorizontal: 22, paddingVertical: 10 }}>
				<Text style={{ color: c.ink, fontWeight: "600", fontSize: 26, marginBottom: 15 }}>会话</Text>
				{!!hint && <Text style={[ui.body, { color: c.muted }]}>{hint}</Text>}
				{[true, false].map((waiting) => {
					const items = list.filter((s) => !!s.waiting === waiting);
					return (
						!!items.length && (
							<View key={String(waiting)} style={{ marginBottom: 18 }}>
								<Text style={[ui.fine, { color: c.muted, paddingVertical: 6 }]}>{waiting ? "等你确认" : "最近"}</Text>
								{items.map((s) => (
									<Pressable
										accessibilityRole="button"
										key={s.id}
										onPress={() => open(s.id)}
										disabled={!!opening || (remote && source.status !== "connected")}
										style={({ pressed }) => [
											ui.row,
											{
												gap: 13,
												paddingVertical: 14,
												opacity: pressed ? 0.5 : 1,
												borderBottomWidth: 1,
												borderColor: c.line,
											},
										]}
									>
										{waiting ? (
											<ShieldQuestion size={20} color={c.brand} />
										) : (
											<MessageCircle size={20} color={c.muted} />
										)}
										<View style={ui.grow}>
											<Text numberOfLines={1} style={[ui.body, { color: c.ink, fontWeight: "500" }]}>
												{s.title}
											</Text>
											<Text style={[ui.fine, { color: c.muted }]}>
												{s.project}
												{s.running && !waiting ? " · 进行中" : ""}
											</Text>
										</View>
										{opening === s.id ? (
											<ActivityIndicator color={c.brand} />
										) : (
											<ChevronRight color={c.muted} size={18} />
										)}
									</Pressable>
								))}
							</View>
						)
					);
				})}
			</ScrollView>
			<Pressable
				accessibilityRole="button"
				style={[ui.row, ui.action, { margin: 16, backgroundColor: c.subtle }]}
				onPress={() => (remote ? change(new Demo()) : setPage("pair"))}
			>
				<Monitor size={18} color={c.brand} />
				<Text style={{ color: c.brand, fontWeight: "600" }}>{remote ? "断开并返回演示" : "连接电脑"}</Text>
			</Pressable>
		</>
	);
}

export function App() {
	const c = usePalette();
	const [source, change] = useState<Demo | Remote>(() => new Demo());
	useEffect(() => () => source.dispose(), [source]);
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
						<Phone key={source instanceof Remote ? "remote" : "demo"} source={source} change={change} />
					</KeyboardAvoidingView>
				</SafeAreaView>
			</View>
		</SafeAreaProvider>
	);
}
