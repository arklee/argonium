import * as Clipboard from "expo-clipboard";
import Check from "lucide-react-native/icons/check";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Copy from "lucide-react-native/icons/copy";
import FileCode2 from "lucide-react-native/icons/file-code-2";
import X from "lucide-react-native/icons/x";
import { memo, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { IconButton, Mark, ui, usePalette } from "./theme";
import { blocks, type Message } from "./thread";

const mono = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

function CopyButton({ text }: { text: string }) {
	const [copied, setCopied] = useState(false);
	const [failed, setFailed] = useState(false);
	async function copy() {
		try {
			const ok = await Clipboard.setStringAsync(text);
			setCopied(ok);
			setFailed(!ok);
			setTimeout(() => setCopied(false), 1800);
		} catch {
			setFailed(true);
		}
	}
	const c = usePalette();
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={copied ? "已复制" : "复制"}
			onPress={copy}
			style={[ui.row, { minWidth: 44, minHeight: 44, justifyContent: "flex-end" }]}
		>
			{failed && <Text style={{ color: c.warning }}>复制失败</Text>}
			{copied ? <Check size={17} color={c.brand} /> : <Copy size={16} color={c.muted} />}
		</Pressable>
	);
}

export function Code({
	text,
	language,
	closed,
	change,
}: {
	text: string;
	language: string;
	closed: boolean;
	change?: boolean;
}) {
	const c = usePalette();
	const [open, setOpen] = useState(false);
	const title = language || "代码片段";
	return (
		<>
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={change ? `查看更改：${title}` : "只读查看代码"}
				disabled={!closed}
				onPress={() => setOpen(true)}
				style={[ui.row, { padding: 14, gap: 12, backgroundColor: c.subtle, borderRadius: 15 }]}
			>
				<FileCode2 color={c.brand} size={22} />
				<View style={ui.grow}>
					<Text numberOfLines={1} ellipsizeMode="middle" style={{ fontSize: 15, fontWeight: "600", color: c.ink }}>
						{title}
					</Text>
					<Text style={[ui.fine, { color: c.muted }]}>
						{change ? "查看更改 · 只读" : closed ? `${text.split("\n").length} 行 · 只读` : "正在生成代码…"}
					</Text>
				</View>
				{closed && <ChevronRight size={18} color={c.muted} />}
			</Pressable>
			{open && (
				<Modal visible animationType="slide" onRequestClose={() => setOpen(false)}>
					<SafeAreaProvider>
						<SafeAreaView style={[ui.grow, { backgroundColor: c.canvas }]}>
							<View style={[ui.grow, { width: "100%", maxWidth: 720, alignSelf: "center", backgroundColor: c.paper }]}>
								<View style={[ui.nav, { paddingRight: 20, borderBottomWidth: 1, borderColor: c.line }]}>
									<IconButton label="关闭预览" icon={X} press={() => setOpen(false)} />
									<Text numberOfLines={1} style={[ui.grow, ui.title, { color: c.ink, textAlign: "center" }]}>
										{title} · 只读
									</Text>
									<CopyButton text={text} />
								</View>
								<ScrollView contentContainerStyle={{ padding: 18 }}>
									{change && (
										<Text selectable style={[ui.fine, { color: c.muted, marginBottom: 12 }]}>
											{title}
										</Text>
									)}
									<Text selectable style={{ fontFamily: mono, color: c.ink, fontSize: 14, lineHeight: 23 }}>
										{text}
									</Text>
								</ScrollView>
							</View>
						</SafeAreaView>
					</SafeAreaProvider>
				</Modal>
			)}
		</>
	);
}

function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
	const c = usePalette();
	return (
		<View style={{ gap: 10 }}>
			{blocks(text).map((b, index) => {
				const key = `${b.kind}-${index}`;
				if (b.kind === "code") return <Code key={key} {...b} closed={b.closed || !streaming} />;
				return (
					<View key={key} style={[ui.row, { alignItems: "flex-start" }]}>
						{b.kind === "bullet" && <Text style={[ui.body, { color: c.brand }]}>•</Text>}
						<Text selectable style={[ui.grow, ui.body, { color: c.ink }, b.kind === "heading" && ui.title]}>
							{b.text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((piece, i) => {
								const token = `span-${i}`;
								if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4)
									return (
										<Text key={token} style={{ fontWeight: "600" }}>
											{piece.slice(2, -2)}
										</Text>
									);
								if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2)
									return (
										<Text
											key={token}
											style={{ fontFamily: mono, fontSize: 15, backgroundColor: c.subtle, color: c.brand }}
										>
											{piece.slice(1, -1)}
										</Text>
									);
								return piece;
							})}
						</Text>
					</View>
				);
			})}
		</View>
	);
}

export const Bubble = memo(function Bubble({
	role,
	text,
	streaming,
}: {
	role: Message["role"];
	text: string;
	streaming: boolean;
}) {
	const c = usePalette();
	if (role === "user")
		return (
			<View
				style={{
					paddingHorizontal: 16,
					paddingVertical: 11,
					borderRadius: 21,
					borderBottomRightRadius: 6,
					alignSelf: "flex-end",
					maxWidth: "90%",
					backgroundColor: c.tint,
					marginBottom: 20,
				}}
			>
				<Text selectable style={[ui.body, { color: c.ink }]}>
					{text}
				</Text>
			</View>
		);
	if (role === "error") return <Text style={{ color: c.warning, marginBottom: 18 }}>{text}</Text>;
	return (
		<View style={{ marginBottom: 22 }}>
			<View style={[ui.row, { marginBottom: 5 }]}>
				<Mark />
				<Text style={[ui.grow, { fontWeight: "600", fontSize: 15, color: c.ink }]}>Argonium</Text>
				{!streaming && <CopyButton text={text} />}
			</View>
			<Markdown text={text} streaming={streaming} />
		</View>
	);
});
