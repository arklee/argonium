import Monitor from "lucide-react-native/icons/monitor";
import Usb from "lucide-react-native/icons/usb";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Keyboard,
	Platform,
	Pressable,
	ScrollView,
	Switch,
	Text,
	TextInput,
	View,
} from "react-native";
import { Demo } from "./demo";
import { connect, type Pairing, pair, type Remote } from "./remote";
import { forgetPairing, rememberPairing, savedPairing } from "./storage";
import { ui, usePalette } from "./theme";

const native = Platform.OS !== "web";

export function Connect({ done, notice }: { done: (source: Demo | Remote) => void; notice: string }) {
	const c = usePalette();
	const [url, setUrl] = useState(() =>
		!native && ["127.0.0.1", "localhost"].includes(window.location.hostname) ? "http://127.0.0.1:7980" : "",
	);
	const [code, setCode] = useState("");
	const [error, setError] = useState(notice);
	const [busy, setBusy] = useState(false);
	const [loading, setLoading] = useState(native);
	const [remember, setRemember] = useState(native);
	const [saved, setSaved] = useState<Pairing>();
	const pending = useRef<AbortController | null>(null);
	const pin = useRef<ComponentRef<typeof TextInput>>(null);
	useEffect(() => {
		let live = true;
		if (native) {
			void savedPairing()
				.then((value) => {
					if (!live || !value) return;
					// A forwarded port can disappear or change owners. Don't silently send a token to localhost on launch.
					if (value.origin.startsWith("https:")) done(connect(value));
					else setSaved(value);
				})
				.catch(() => {
					if (live) setError("无法读取保存的连接。请检查系统安全存储或重新配对。");
				})
				.finally(() => {
					if (live) setLoading(false);
				});
		}
		return () => {
			live = false;
			pending.current?.abort();
		};
	}, [done]);

	async function submit() {
		if (pending.current) return;
		if (saved) return done(connect(saved));
		// Clear the single-use code before iOS offers to save the field as a password.
		pin.current?.clear();
		setCode("");
		Keyboard.dismiss();
		const controller = new AbortController();
		pending.current = controller;
		const timer = setTimeout(() => controller.abort(), 12000);
		setBusy(true);
		setError("");
		try {
			const credentials = await pair(url, code, controller.signal);
			clearTimeout(timer);
			if (remember) {
				try {
					await rememberPairing(credentials);
				} catch {
					Alert.alert("未能保存连接", "本次仍可使用。关闭应用后，需要重新配对。");
				}
			}
			if (!controller.signal.aborted) done(connect(credentials));
		} catch (e) {
			setCode(code);
			setError(
				controller.signal.aborted
					? "连接超时，请检查网关地址。"
					: e instanceof Error && !(e instanceof TypeError)
						? e.message
						: "无法连接，请检查网关地址、网络或端口转发。",
			);
			setBusy(false);
		} finally {
			clearTimeout(timer);
			pending.current = null;
		}
	}
	async function forget() {
		setBusy(true);
		try {
			await forgetPairing();
			setSaved(undefined);
			setError("");
		} catch {
			setError("无法清除保存的连接，请重试或在电脑上吊销设备。");
		} finally {
			setBusy(false);
		}
	}
	if (loading) return <ActivityIndicator style={ui.grow} color={c.brand} />;
	const disabled = busy || (!saved && (!url.trim() || !code.trim()));
	return (
		<ScrollView
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={{ padding: 24, gap: 16, flexGrow: 1, justifyContent: "center" }}
		>
			<Monitor size={36} color={c.brand} />
			<Text style={[ui.title, { fontSize: 26, color: c.ink }]}>连接电脑</Text>
			{saved ? (
				<>
					<Text style={[ui.body, { color: c.ink }]}>{saved.origin}</Text>
					<Text style={[ui.body, { color: c.muted }]}>请先确认本机端口仍转发到你配对的电脑，再继续连接。</Text>
				</>
			) : (
				<>
					<Text style={[ui.body, { color: c.muted }]}>
						在电脑的「设置 → 设备」生成配对码。连接后可选择项目和模型，助手会按会话权限修改电脑上的文件。
					</Text>
					<TextInput
						accessibilityLabel="网关地址"
						placeholder="https://gateway.example.com"
						placeholderTextColor={c.muted}
						style={{ backgroundColor: c.subtle, color: c.ink, borderRadius: 14, padding: 15, fontSize: 16 }}
						autoCapitalize="none"
						autoCorrect={false}
						autoComplete="url"
						keyboardType="url"
						value={url}
						onChangeText={setUrl}
						editable={!busy}
						onSubmitEditing={() => pin.current?.focus()}
					/>
					{Platform.OS === "android" && (
						<Pressable
							accessibilityRole="button"
							disabled={busy}
							onPress={() => setUrl("http://127.0.0.1:7980")}
							style={[ui.row, { minHeight: 40 }]}
						>
							<Usb size={17} color={c.brand} />
							<Text style={{ color: c.brand }}>填入 ADB 转发地址 · 7980</Text>
						</Pressable>
					)}
					<TextInput
						ref={pin}
						accessibilityLabel="8 位配对码"
						placeholder="8 位配对码"
						placeholderTextColor={c.muted}
						style={{ backgroundColor: c.subtle, color: c.ink, borderRadius: 14, padding: 15, fontSize: 16 }}
						autoCapitalize="characters"
						autoCorrect={false}
						autoComplete="one-time-code"
						secureTextEntry
						value={code}
						onChangeText={setCode}
						editable={!busy}
						onSubmitEditing={() => !disabled && submit()}
					/>
					{native && (
						<View style={ui.row}>
							<Text style={[ui.grow, ui.body, { color: c.ink }]}>在这台手机上记住连接</Text>
							<Switch
								accessibilityLabel="记住连接"
								disabled={busy}
								value={remember}
								onValueChange={setRemember}
								trackColor={{ true: c.brand }}
							/>
						</View>
					)}
				</>
			)}
			{!!error && (
				<Text accessibilityRole="alert" style={{ color: c.warning }}>
					{error}
				</Text>
			)}
			<Pressable
				accessibilityRole="button"
				disabled={disabled}
				onPress={submit}
				style={[ui.action, { backgroundColor: c.brand, opacity: disabled ? 0.55 : 1 }]}
			>
				{busy ? (
					<ActivityIndicator color={c.inverse} />
				) : (
					<Text style={{ color: c.inverse, fontWeight: "600", fontSize: 16 }}>
						{saved ? "连接已配对的电脑" : "配对并连接"}
					</Text>
				)}
			</Pressable>
			<Pressable
				accessibilityRole="button"
				disabled={busy}
				onPress={() => (saved ? forget() : done(new Demo()))}
				style={ui.action}
			>
				<Text style={{ color: c.brand, fontWeight: "500" }}>{saved ? "忘记此电脑" : "体验本地演示"}</Text>
			</Pressable>
		</ScrollView>
	);
}
