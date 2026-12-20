import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
	clampFontSize,
	DEFAULT_SIZE,
	densityForFonts,
	FONT_SUGGESTIONS,
	type FontRole,
	familyStack,
	getFonts,
	MAX_FONT_SIZE,
	MIN_FONT_SIZE,
	setFont,
	setTextDensity,
	TEXT_DENSITIES,
	type TextDensity,
} from "@/lib/fonts";
import { cn } from "@/lib/utils";

/**
 * Font family picker: the suggestions, each shown in its own font, plus any installed font typed in the
 * search box. The choice applies only once picked, so the popover never moves while the page re-lays out
 * in the new font (the native datalist did, and flickered).
 */
export function FontPicker({
	role,
	value,
	onChange,
	ariaLabel,
}: {
	role: FontRole;
	/** Empty: the default stack. */
	value: string;
	onChange: (family: string) => void;
	ariaLabel: string;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);

	const typed = query.trim();
	const needle = typed.toLowerCase();
	// A family typed earlier stays listed next to the suggestions.
	const known =
		value && !FONT_SUGGESTIONS[role].includes(value) ? [value, ...FONT_SUGGESTIONS[role]] : FONT_SUGGESTIONS[role];
	const matches = known.filter((name) => name.toLowerCase().includes(needle));
	// "" is the system default; a typed family that is not a suggestion comes first so Enter picks it.
	const custom = typed !== "" && !matches.some((name) => name.toLowerCase() === needle);
	const options = [...(custom ? [typed] : []), ...(typed ? [] : [""]), ...matches];

	const choose = (family: string) => {
		setOpen(false);
		if (family !== value) onChange(family);
	};
	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.nativeEvent.isComposing) return;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			if (options.length === 0) return;
			const step = e.key === "ArrowDown" ? 1 : -1;
			setActive((i) => (i + step + options.length) % options.length);
		} else if (e.key === "Enter") {
			e.preventDefault();
			const family = options[active];
			if (family !== undefined) choose(family);
		}
	};

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) {
					setQuery("");
					setActive(Math.max(0, ["", ...known].indexOf(value)));
				}
			}}
		>
			<PopoverTrigger
				aria-label={ariaLabel}
				className="flex h-8 w-44 min-w-0 items-center gap-1.5 rounded-lg bg-foreground/[0.05] px-2.5 text-[13px] outline-none hover:bg-foreground/[0.08] focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-muted dark:bg-input/30"
			>
				<span
					className={cn("min-w-0 flex-1 truncate text-left", !value && "text-muted-foreground")}
					style={value ? { fontFamily: familyStack(role, value) } : undefined}
					title={value || undefined}
				>
					{value || t("settings.general.fontDefault")}
				</span>
				<ChevronDown className="size-4 shrink-0 opacity-50" />
			</PopoverTrigger>
			<PopoverContent align="end" className="w-64 p-0">
				<div className="border-b px-3">
					<input
						value={query}
						onChange={(e) => {
							setQuery(e.target.value);
							setActive(0);
						}}
						onKeyDown={onKeyDown}
						placeholder={t("settings.general.fontSearch")}
						aria-label={t("settings.general.fontSearch")}
						role="combobox"
						aria-expanded
						aria-controls={`font-list-${role}`}
						aria-activedescendant={options[active] !== undefined ? `font-option-${role}-${active}` : undefined}
						className="h-9 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
						spellCheck={false}
						autoFocus
					/>
				</div>
				<div id={`font-list-${role}`} role="listbox" className="max-h-72 overflow-y-auto p-1">
					{options.map((family, i) => {
						const selected = family === value;
						return (
							<div
								key={family || "\0default"}
								id={`font-option-${role}-${i}`}
								role="option"
								aria-selected={selected}
								tabIndex={-1}
								onMouseMove={() => setActive(i)}
								onClick={() => choose(family)}
								onKeyDown={() => undefined}
								className={cn(
									"flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm",
									i === active && "bg-accent text-accent-foreground",
								)}
							>
								<span
									className={cn("min-w-0 flex-1 truncate", !family && "text-muted-foreground")}
									style={family ? { fontFamily: familyStack(role, family) } : undefined}
								>
									{family === ""
										? t("settings.general.fontDefault")
										: custom && i === 0
											? t("settings.general.fontUse", { name: family })
											: family}
								</span>
								{selected && <Check className="size-4 shrink-0" />}
							</div>
						);
					})}
				</div>
			</PopoverContent>
		</Popover>
	);
}

/** One font role: a family (any installed font, with suggestions) and a size in px, applied as you type. */
export function FontInput({ role }: { role: FontRole }) {
	const { t } = useTranslation();
	const [pref, setPref] = useState(() => getFonts()[role]);
	const [sizeDraft, setSizeDraft] = useState(String(pref.size));
	const apply = (next: typeof pref) => {
		setPref(next);
		setFont(role, next);
	};
	const commitSize = () => {
		const typed = Number(sizeDraft);
		const size = sizeDraft.trim() === "" ? DEFAULT_SIZE[role] : clampFontSize(typed, pref.size);
		setSizeDraft(String(size));
		if (size !== pref.size) apply({ ...pref, size });
	};
	return (
		<div className="flex min-w-0 items-center gap-1.5">
			<FontPicker
				role={role}
				value={pref.family}
				ariaLabel={t(`settings.general.font.${role}`)}
				onChange={(family) => apply({ ...pref, family })}
			/>
			<Input
				type="number"
				inputMode="numeric"
				min={MIN_FONT_SIZE}
				max={MAX_FONT_SIZE}
				step={1}
				value={sizeDraft}
				aria-label={t("settings.general.fontSize", { role: t(`settings.general.font.${role}`) })}
				onChange={(e) => {
					setSizeDraft(e.target.value);
					// Valid sizes apply while typing or using the arrows; anything else is clamped on commit.
					const value = Number(e.target.value);
					if (e.target.value !== "" && value === clampFontSize(value, pref.size)) apply({ ...pref, size: value });
				}}
				onBlur={commitSize}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.nativeEvent.isComposing) commitSize();
				}}
				className="h-8 w-20 shrink-0 text-right tabular-nums"
			/>
			<span className="text-sm text-muted-foreground">px</span>
		</div>
	);
}

/** Segmented density control that sets interface, conversation, code font sizes and line height together. */
export function TextDensityControl() {
	const { t } = useTranslation();
	const [density, setDensity] = useState<TextDensity | undefined>(() => densityForFonts(getFonts()));
	return (
		<fieldset
			aria-label={t("settings.general.textDensity")}
			className="inline-flex items-center rounded-lg border-0 bg-foreground/[0.045] p-0.5 dark:bg-white/[0.06]"
		>
			{TEXT_DENSITIES.map((option) => {
				const selected = density === option;
				return (
					<button
						key={option}
						type="button"
						aria-pressed={selected}
						onClick={() => {
							setTextDensity(option);
							setDensity(option);
						}}
						className={cn(
							"rounded-md px-2.5 py-1 text-[12.5px] text-muted-foreground transition-[background-color,color,box-shadow] duration-150 hover:text-foreground",
							selected &&
								"bg-card font-medium text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.06)] ring-1 ring-foreground/[0.05] dark:bg-white/[0.12] dark:ring-white/[0.08]",
						)}
					>
						{t(`settings.general.textDensityOptions.${option}`)}
					</button>
				);
			})}
		</fieldset>
	);
}

/** Font family selector without raw pixel inputs. */
export function FontFamilyInput({ role }: { role: FontRole }) {
	const { t } = useTranslation();
	const [family, setFamily] = useState(() => getFonts()[role].family);
	return (
		<FontPicker
			role={role}
			value={family}
			ariaLabel={t(`settings.general.font.${role}`)}
			onChange={(nextFamily) => {
				const current = getFonts()[role];
				setFont(role, { ...current, family: nextFamily });
				setFamily(nextFamily);
			}}
		/>
	);
}
