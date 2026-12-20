import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { projectTitle } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

/** Keep the draft local; only its section is needed to guard navigation and settings search. */
export function useSettingsDraft(section: "prompt" | "general", dirty: boolean) {
	useEffect(() => {
		if (!dirty) return;
		useSettings.setState({ dirtySection: section });
		const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", prevent);
		return () => {
			if (useSettings.getState().dirtySection === section) useSettings.setState({ dirtySection: undefined });
			window.removeEventListener("beforeunload", prevent);
		};
	}, [section, dirty]);
}

/** Settings share one elevated card surface per group. */
export function Group({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
	return (
		<section className="mb-7 last:mb-0">
			{(title || actions) && (
				<div className="flex min-h-7 items-center justify-between gap-3 px-0.5 pb-2">
					<h3 className="text-[12.5px] font-medium text-muted-foreground">{title}</h3>
					{actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
				</div>
			)}
			<div className="divide-y divide-border/60 rounded-2xl bg-card px-4 shadow-[0_1px_2px_rgb(0_0_0/0.025)] ring-1 ring-foreground/[0.06] empty:hidden dark:ring-white/[0.06]">
				{children}
			</div>
		</section>
	);
}

export function Row({
	label,
	description,
	children,
	responsive,
}: {
	label: string;
	description?: ReactNode;
	children: ReactNode;
	/** Inside a query container, constrain long values and let hints span both columns on narrow screens. */
	responsive?: boolean;
}) {
	return (
		<div
			className={
				responsive
					? "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-3.5 @sm:gap-x-6"
					: "flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3.5"
			}
		>
			<div className={cn("min-w-0", responsive ? "@max-sm:contents" : description && "flex-[1_1_16rem]")}>
				<div className="text-[13.5px] leading-5 font-medium text-foreground">{label}</div>
				{description && (
					<div className="col-span-2 mt-0.5 max-w-[54ch] text-[12.5px] leading-5 text-muted-foreground">
						{description}
					</div>
				)}
			</div>
			<div className={cn("flex max-w-full items-center", responsive && "col-start-2 row-start-1 max-w-[60cqi]")}>
				{children}
			</div>
		</div>
	);
}

/** A select that reads as its value and a chevron until it is pointed at: no box competing with the row's text. */
export const QUIET_SELECT =
	"h-8 gap-1.5 rounded-lg border-transparent bg-transparent px-2.5 text-[13px] shadow-none hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.06] dark:border-transparent dark:bg-transparent dark:hover:bg-foreground/[0.08] dark:data-[state=open]:bg-foreground/[0.08]";

/** The same quiet trigger for flat choices and grouped service catalogs. */
export function SettingsSelect({
	value,
	valueLabel,
	onChange,
	placeholder,
	ariaLabel,
	disabled,
	children,
}: {
	value: string | undefined;
	valueLabel?: string;
	onChange: (value: string) => void;
	placeholder?: string;
	ariaLabel?: string;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<Select value={value} onValueChange={onChange} disabled={disabled}>
			<SelectTrigger
				size="sm"
				className={cn(
					QUIET_SELECT,
					"min-w-0 max-w-full *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate",
				)}
				aria-label={ariaLabel}
				title={valueLabel}
				data-quiet=""
			>
				<SelectValue placeholder={placeholder}>{valueLabel}</SelectValue>
			</SelectTrigger>
			<SelectContent
				position="popper"
				align="end"
				className="max-w-[min(28rem,calc(100vw-2rem))] [overflow-wrap:anywhere]"
			>
				{children}
			</SelectContent>
		</Select>
	);
}

/** A compact select for a setting row. */
export function Choice<T extends string>({
	options,
	onChange,
	...props
}: {
	value: T | undefined;
	valueLabel?: string;
	options: { value: T; label: string; disabled?: boolean }[];
	onChange: (value: T) => void;
	placeholder?: string;
	ariaLabel?: string;
	disabled?: boolean;
}) {
	return (
		<SettingsSelect {...props} onChange={(v) => onChange(v as T)}>
			{options.map((o) => (
				<SelectItem key={o.value} value={o.value} disabled={o.disabled}>
					{o.label}
				</SelectItem>
			))}
		</SettingsSelect>
	);
}

export function Loading() {
	const { t } = useTranslation();
	return <p className="py-8 text-center text-sm text-muted-foreground">{t("common.loading")}</p>;
}

/** Segmented switch between views of one settings section (scope, tabs). */
export function Segmented<T extends string>({
	value,
	options,
	onChange,
	ariaLabel,
}: {
	value: T;
	options: readonly { value: T; label: string; title?: string }[];
	onChange: (value: T) => void;
	ariaLabel: string;
}) {
	return (
		<fieldset aria-label={ariaLabel} className="m-0 mb-6 flex min-w-0 rounded-xl border-0 bg-foreground/[0.05] p-1">
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					aria-pressed={value === option.value}
					title={option.title}
					onClick={() => onChange(option.value)}
					className={cn(
						"min-w-0 flex-1 truncate rounded-lg px-3 py-1.5 text-[13px] text-muted-foreground transition-all",
						value === option.value &&
							"bg-background font-medium text-foreground shadow-xs ring-1 ring-black/[0.04] dark:bg-white/[0.12] dark:ring-white/[0.06]",
					)}
				>
					{option.label}
				</button>
			))}
		</fieldset>
	);
}

/** MCP alone has separate global and project configuration files. */
export function ScopeSwitch({ mcp }: { mcp: true }) {
	const { t } = useTranslation();
	const cwd = useSettings((s) => s.cwd);
	const scope = useSettings((s) => s.scope);
	const setScope = useSettings((s) => s.setMcpScope);
	const projects = useApp((s) => s.projects);
	if (!mcp || !cwd) return null;
	return (
		<Segmented
			ariaLabel={t("settings.general.scope")}
			value={scope}
			onChange={setScope}
			options={[
				{ value: "global", label: t("settings.general.scopeGlobal") },
				{
					value: "project",
					label: `${t("settings.general.scopeProject")} · ${projectTitle(cwd, projects)}`,
					title: cwd,
				},
			]}
		/>
	);
}
