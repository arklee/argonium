import type { GoalState, SessionState, TodoSnapshot } from "@argonium/shared";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { ui, usePalette } from "./theme";
import { todoWindow } from "./thread";

const goals: Record<GoalState["status"], string> = {
	active: "目标进行中",
	paused: "目标已暂停",
	blocked: "目标受阻",
	complete: "目标已完成",
	budget_limited: "预算已用尽",
	turn_limited: "已达轮次上限",
};

function readGoal(value: unknown) {
	const goal = value as GoalState | undefined;
	if (
		goal &&
		typeof goal.objective === "string" &&
		goal.objective.trim() &&
		Object.keys(goals).includes(goal.status) &&
		Number.isFinite(goal.turns) &&
		Number.isFinite(goal.tokens) &&
		(goal.budget === undefined || Number.isFinite(goal.budget))
	)
		return goal;
}

export function WorkProgress({ session, draft }: { session: SessionState; draft?: (text: string) => void }) {
	const goal = readGoal(session.extensionStates?.["builtin:goal"]);
	if (!goal || session.pendingInteractions.length) return null;
	return <ProgressCard goal={goal} draft={draft} />;
}

export function ProgressCard({
	goal,
	todo,
	live = false,
	draft,
	defaultExpanded = false,
}: {
	goal?: GoalState;
	todo?: TodoSnapshot;
	live?: boolean;
	draft?: (text: string) => void;
	defaultExpanded?: boolean;
}) {
	const c = usePalette();
	const { height } = useWindowDimensions();
	const [expanded, setExpanded] = useState(defaultExpanded);

	const [all, setAll] = useState(false);
	const plan = todo && todoWindow(todo.items, live, all);
	const Chevron = expanded ? ChevronDown : ChevronRight;
	const raise = goal && (goal.status === "budget_limited" || (goal.budget !== undefined && goal.tokens >= goal.budget));
	return (
		<View
			style={
				todo && !live && !expanded ? undefined : { backgroundColor: c.subtle, borderRadius: 16, paddingHorizontal: 12 }
			}
		>
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded }}
				onPress={() => setExpanded(!expanded)}
				style={[ui.row, { minHeight: 44 }]}
			>
				{goal && <Text style={[ui.fine, { color: c.brand }]}>{goals[goal.status]}</Text>}
				{todo && plan && (
					<Text style={[ui.fine, { color: c.ink }]}>步骤{plan.total ? ` ${plan.done}/${plan.total}` : ""}</Text>
				)}
				<Text numberOfLines={1} style={[ui.grow, ui.fine, { color: c.muted }]}>
					{plan?.summary ?? goal?.objective}
				</Text>
				<Chevron size={16} color={c.muted} />
			</Pressable>
			{expanded && !todo && (
				<ScrollView
					nestedScrollEnabled
					keyboardShouldPersistTaps="handled"
					style={{ maxHeight: Math.min(180, height * 0.22), borderTopWidth: 1, borderColor: c.line }}
					contentContainerStyle={{ paddingVertical: 8, gap: 6 }}
				>
					{goal && (
						<>
							<Text style={{ color: c.ink }}>{goal.objective}</Text>
							<Text style={[ui.fine, { color: c.muted }]}>
								{goal.turns} 轮 · {goal.tokens.toLocaleString()}
								{goal.budget !== undefined && ` / ${goal.budget.toLocaleString()}`} tokens
							</Text>
							{draft && goal.status !== "active" && goal.status !== "complete" && (
								<Pressable
									accessibilityRole="button"
									accessibilityHint="仅填入消息框，不会发送"
									onPress={() => draft(raise ? "/goal resume --tokens " : "/goal resume")}
									style={[ui.action, { alignSelf: "flex-start", backgroundColor: c.tint }]}
								>
									<Text style={{ color: c.brand }}>{raise ? "提高预算" : "继续目标"}</Text>
								</Pressable>
							)}
						</>
					)}
				</ScrollView>
			)}
			{expanded && todo && plan && (
				<View style={{ borderTopWidth: 1, borderColor: c.line, paddingVertical: 8, gap: 8 }}>
					{plan.rows.map(({ number, step, label, description, completed, highlight }) => (
						<View key={number} style={[ui.row, { alignItems: "flex-start" }]}>
							<Text style={[ui.fine, { color: highlight ? c.brand : c.muted }]}>
								{number} · {label}
							</Text>
							<View style={ui.grow}>
								<Text style={[ui.fine, { color: completed ? c.muted : c.ink }]}>{step}</Text>
								{!!description && <Text style={[ui.fine, { color: c.muted }]}>{description}</Text>}
							</View>
						</View>
					))}
					{!!todo.explanation && <Text style={[ui.fine, { color: c.muted }]}>{todo.explanation}</Text>}
					{plan.overflow && (
						<Pressable
							accessibilityRole="button"
							accessibilityState={{ expanded: all }}
							onPress={() => setAll(!all)}
							style={[ui.center, { minHeight: 44 }]}
						>
							<Text style={[ui.fine, { color: c.brand }]}>{all ? "收起清单" : `查看全部 ${todo.items.length} 项`}</Text>
						</Pressable>
					)}
				</View>
			)}
		</View>
	);
}
