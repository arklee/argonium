import type { ModelInfo, SessionState } from "@argonium/shared";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import X from "lucide-react-native/icons/x";
import { useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, Modal, Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { Remote } from "./remote";
import { IconButton, ui, usePalette } from "./theme";

const modes = { "read-only": "只读", "workspace-write": "项目内可写", "full-access": "完全访问" };

export function ModelPicker({
	source,
	session,
	current,
	disabled,
}: {
	source: Remote;
	session: SessionState;
	current?: ModelInfo;
	disabled: boolean;
}) {
	const c = usePalette();
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const mode = session.readOnly ? "只读会话" : session.planMode?.active ? "计划模式" : modes[session.permissionMode];
	const query = search.trim().toLowerCase();
	const models = source.models;
	const label = current?.id ?? (models || source.modelError ? "选择编程模型" : "正在读取模型…");
	async function choose(model: ModelInfo) {
		if (disabled || saving) return;
		if (model === current) return setOpen(false);
		setSaving(true);
		try {
			await source.setModel(session.sessionId, model);
			setOpen(false);
		} catch {
			setError("切换失败，请确认会话空闲并刷新模型列表。");
		} finally {
			setSaving(false);
		}
	}
	return (
		<>
			<View style={ui.row}>
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={`选择编程模型，${label}`}
					disabled={disabled}
					style={[ui.row, { minHeight: 44, flexShrink: 1, paddingHorizontal: 6 }]}
					onPress={() => {
						Keyboard.dismiss();
						setSearch("");
						setError("");
						setOpen(true);
					}}
				>
					<Text numberOfLines={1} style={{ color: c.brand, fontWeight: "600", flexShrink: 1 }}>
						{label}
					</Text>
					{!disabled && <ChevronDown size={16} color={c.brand} />}
				</Pressable>
				<View style={ui.grow} />
				<Text style={[ui.fine, { color: mode === modes["full-access"] ? c.warning : c.muted }]}>{mode}</Text>
			</View>
			{open && (
				<Modal visible animationType="slide" onRequestClose={() => (saving ? undefined : setOpen(false))}>
					<SafeAreaProvider>
						<SafeAreaView style={[ui.grow, ui.center, { backgroundColor: c.canvas }]}>
							<View style={[ui.grow, { width: "100%", maxWidth: 520, backgroundColor: c.paper }]}>
								<View style={ui.nav}>
									<IconButton label="关闭选择" icon={X} disabled={saving} press={() => setOpen(false)} />
									<Text style={[ui.title, { color: c.ink }]}>选择编程模型</Text>
									<IconButton
										label="刷新模型"
										icon={RefreshCw}
										disabled={saving || disabled}
										press={() => {
											setError("");
											void source.refreshModels();
										}}
									/>
								</View>
								<View style={{ paddingHorizontal: 20, gap: 10 }}>
									<Text style={[ui.fine, { color: c.muted }]}>只切换当前会话，不更改电脑的默认模型。</Text>
									<TextInput
										accessibilityLabel="搜索模型"
										placeholder="搜索模型或供应商"
										placeholderTextColor={c.muted}
										autoCorrect={false}
										autoCapitalize="none"
										value={search}
										onChangeText={setSearch}
										style={{ fontSize: 16, padding: 12, borderRadius: 14, backgroundColor: c.subtle, color: c.ink }}
									/>
									{!!(error || source.modelError) && (
										<Text accessibilityRole="alert" style={{ color: c.warning }}>
											{error || source.modelError}
										</Text>
									)}
									{(saving || (!models && !source.modelError)) && <ActivityIndicator color={c.brand} />}
								</View>
								<FlatList
									keyboardShouldPersistTaps="handled"
									keyboardDismissMode="on-drag"
									contentContainerStyle={{ padding: 20 }}
									data={models?.filter((m) =>
										[m.name, m.id, m.providerName || m.provider].some((v) => v.toLowerCase().includes(query)),
									)}
									keyExtractor={(m) => `${m.provider}/${m.id}`}
									ListEmptyComponent={
										models ? (
											<Text style={[ui.body, { color: c.muted }]}>
												{models.length ? "没有匹配的模型" : "请先在电脑的「设置 → 供应商」添加或登录编程模型。"}
											</Text>
										) : undefined
									}
									renderItem={({ item }) => (
										<Pressable
											accessibilityRole="button"
											accessibilityState={{ selected: current === item }}
											disabled={saving || disabled}
											onPress={() => choose(item)}
											style={[ui.row, { paddingVertical: 12, borderBottomWidth: 1, borderColor: c.line }]}
										>
											<View style={ui.grow}>
												<Text style={[ui.body, { color: c.ink }]}>{item.id}</Text>
												<Text style={[ui.fine, { color: c.muted }]}>{item.providerName || item.provider}</Text>
											</View>
											{current === item && <Check color={c.brand} size={20} />}
										</Pressable>
									)}
								/>
							</View>
						</SafeAreaView>
					</SafeAreaProvider>
				</Modal>
			)}
		</>
	);
}
