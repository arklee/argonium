import type { GoalState, SessionState } from "@argonium/shared";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { ui, usePalette } from "./theme";

const goals: Record<GoalState["status"], string> = {
	active: "目标进行中",
	paused: "目标已暂停",
	blocked: "目标受阻",
	complete: "目标已完成",
	budget_limited: "预算已用尽",
	turn_limited: "已达轮次上限",
};
const steps = { pending: "待办", in_progress: "进行中", completed: "已完成" };
type Todo = { items: { step: string; status: keyof typeof steps }[]; explanation?: string };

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

function readTodo(value: unknown) {
	const todo = value as Todo | undefined;
	if (
		Array.isArray(todo?.items) &&
		todo.items.length &&
		(todo.explanation === undefined || typeof todo.explanation === "string") &&
		todo.items.every(
			(item) => typeof item?.step === "string" && item.step.trim() && Object.keys(steps).includes(item.status),
		)
	)
		return todo;
}

export function WorkProgress({ session, draft }: { session: SessionState; draft?: (text: string) => void }) {
	const c = usePalette();
	const { height } = useWindowDimensions();
	const [expanded, setExpanded] = useState(false);
	const goal = readGoal(session.extensionStates?.["builtin:goal"]);
	const todo = readTodo(session.extensionStates?.["builtin:todo"]);
	if ((!goal && !todo) || session.pendingInteractions.length) return null;

	const items = todo?.items ?? [];
	const done = items.filter((item) => item.status === "completed").length;
	const next = items.find((item) => item.status === "in_progress") ?? items.find((item) => item.status === "pending");
	const Chevron = expanded ? ChevronDown : ChevronRight;
	const raise = goal && (goal.status === "budget_limited" || (goal.budget !== undefined && goal.tokens >= goal.budget));
	return (
		<View style={{ backgroundColor: c.subtle, borderRadius: 16, paddingHorizontal: 12 }}>
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded }}
				onPress={() => setExpanded(!expanded)}
				style={[ui.row, { minHeight: 44 }]}
			>
				{goal && <Text style={[ui.fine, { color: c.brand }]}>{goals[goal.status]}</Text>}
				{todo && (
					<Text style={[ui.fine, { color: c.ink }]}>
						待办 {done}/{items.length}
					</Text>
				)}
				<Text numberOfLines={1} style={[ui.grow, ui.fine, { color: c.muted }]}>
					{next?.step ?? goal?.objective ?? "全部完成"}
				</Text>
				<Chevron size={16} color={c.muted} />
			</Pressable>
			{expanded && (
				<ScrollView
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
					{!!todo?.explanation && <Text style={[ui.fine, { color: c.muted }]}>{todo.explanation}</Text>}
					{items.map(({ step, status }, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: steps are positional and may repeat
						<View key={index} style={[ui.row, { alignItems: "flex-start" }]}>
							<Text style={[ui.fine, { color: status === "in_progress" ? c.brand : c.muted }]}>{steps[status]}</Text>
							<Text style={[ui.grow, ui.fine, { color: status === "completed" ? c.muted : c.ink }]}>{step}</Text>
						</View>
					))}
				</ScrollView>
			)}
		</View>
	);
}
