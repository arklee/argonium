import type { LucideIcon } from "lucide-react-native";
import { Pressable, StyleSheet, useColorScheme, View } from "react-native";
import Svg, { Path } from "react-native-svg";

const light = {
	paper: "#FFFFFF",
	canvas: "#EEF2F0",
	ink: "#182520",
	muted: "#68766F",
	line: "#E3E9E6",
	tint: "#E4F4EC",
	brand: "#08725E",
	subtle: "#F4F6F5",
	inverse: "#FFFFFF",
	warning: "#A44631",
};
const dark = {
	paper: "#141917",
	canvas: "#0C100F",
	ink: "#EEF4F0",
	muted: "#A6B4AD",
	line: "#303A35",
	tint: "#203831",
	brand: "#83D6BB",
	subtle: "#202724",
	inverse: "#102D25",
	warning: "#FFA78B",
};
export const usePalette = () => (useColorScheme() === "dark" ? dark : light);
export const ui = StyleSheet.create({
	row: { flexDirection: "row", alignItems: "center", gap: 8 },
	grow: { flex: 1, minWidth: 0 },
	nav: {
		height: 60,
		paddingHorizontal: 8,
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	title: { fontSize: 17, fontWeight: "600", letterSpacing: -0.3 },
	body: { fontSize: 16, lineHeight: 26 },
	fine: { fontSize: 13, lineHeight: 19 },
	center: { justifyContent: "center", alignItems: "center" },
	action: { minHeight: 46, borderRadius: 23, alignItems: "center", justifyContent: "center", paddingHorizontal: 18 },
});
export function IconButton({
	icon: Icon,
	label,
	press,
	disabled,
	filled,
}: {
	icon: LucideIcon;
	label: string;
	press: () => void;
	disabled?: boolean;
	filled?: boolean;
}) {
	const c = usePalette();
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={label}
			disabled={disabled}
			onPress={press}
			style={({ pressed }) => [ui.center, { width: 44, height: 44, opacity: pressed ? 0.55 : 1 }]}
		>
			{filled ? (
				<View
					style={[
						ui.center,
						{ width: 36, height: 36, backgroundColor: c.brand, opacity: disabled ? 0.4 : 1, borderRadius: 18 },
					]}
				>
					<Icon size={21} color={c.inverse} />
				</View>
			) : (
				<Icon size={22} strokeWidth={1.9} color={disabled ? c.muted : c.ink} />
			)}
		</Pressable>
	);
}
export function Mark() {
	const color = usePalette().brand;
	return (
		<Svg width={23} height={23} viewBox="10 10 80 80" fill={color}>
			<Path opacity=".65" d="M44 28 61 26 74 54H54L46 37Z" />
			<Path d="M16 75 39 26Q42.75 18 50 18T61 26L63 30.3Q56 27.4 51 39L34 76Q32 80 28 80H19Q13.65 80 16 75Z" />
			<Path d="M41 77 46.6 65Q48 62 51 62H77.75L84 75Q86.35 80 81 80H43Q39.6 80 41 77Z" />
		</Svg>
	);
}
