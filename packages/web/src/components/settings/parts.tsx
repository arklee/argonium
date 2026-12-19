import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { projectTitle } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

/** A titled run of settings: rows separated by hairlines, with no box around them. */
export function Group({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
	return (
		<section className="mb-8 last:mb-0">
			{(title || actions) && (
				<div className="flex min-h-7 items-center justify-between gap-3 border-b border-foreground/[0.08] pb-2">
					<h3 className="text-[13px] font-medium text-muted-foreground">{title}</h3>
					{actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
				</div>
			)}
			<div className="divide-y divide-foreground/[0.06] empty:hidden">{children}</div>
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
					? "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-3 @sm:gap-x-6"
					: "flex items-center justify-between gap-8 py-3"
			}
		>
			<div className={cn("min-w-0", responsive && "@max-sm:contents")}>
				<div className="text-[13.5px] leading-5 font-medium text-foreground">{label}</div>
				{description && (
					<div className="col-span-2 mt-0.5 max-w-[54ch] text-[12.5px] leading-[1.45] text-muted-foreground">
						{description}
					</div>
				)}
			</div>
			<div className={cn("flex shrink-0 items-center", responsive && "col-start-2 row-start-1 max-w-[60cqi]")}>
				{children}
			</div>
		</div>
	);
}

/** A select that reads as its value and a chevron until it is pointed at: no box competing with the row's text. */
export const QUIET_SELECT =
	"h-8 gap-1.5 rounded-lg border-transparent bg-transparent px-2.5 text-[13.5px] shadow-none hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.06] dark:border-transparent dark:bg-transparent dark:hover:bg-foreground/[0.08] dark:data-[state=open]:bg-foreground/[0.08]";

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

/** "All projects" / "Project · name" switch for sections with project-level settings (needs a project). */
export function ScopeSwitch({ mcp = false }: { mcp?: boolean } = {}) {
	const { t } = useTranslation();
	const cwd = useSettings((s) => s.cwd);
	const scope = useSettings((s) => s.scope);
	const setScope = useSettings((s) => s.setScope);
	const projects = useApp((s) => s.projects);
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("settings.project"),
	);
	if (!cwd || (!supported && !mcp)) return null;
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

/**
 * A download source: one of `presets` or a custom HTTPS base URL (validated by the backend). With
 * `env`, the backend pins the source by environment variable and the picker only shows it.
 */
export function MirrorPicker({
	label,
	description,
	presets,
	env,
	placeholder,
	value,
	onChange,
}: {
	label: string;
	description: ReactNode;
	presets: { id: string; label: string }[];
	env?: { name: string; value: string };
	placeholder: string;
	value: string;
	onChange: (value: string) => void;
}) {
	const { t } = useTranslation();
	const [choice, setChoice] = useState(() => (presets.some((p) => p.id === value) ? value : "custom"));
	if (env) {
		return (
			<Row label={label} description={description}>
				<span className="font-mono text-xs text-muted-foreground" title={t("settings.plugins.mirrorEnv")}>
					{env.name}={env.value}
				</span>
			</Row>
		);
	}
	return (
		<div className="py-3.5">
			<div className="flex items-center justify-between gap-8">
				<div className="min-w-0">
					<div className="text-[14px] leading-5">{label}</div>
					<div className="mt-1 max-w-[56ch] text-[13px] leading-[1.45] text-muted-foreground">{description}</div>
				</div>
				<Select
					value={choice}
					onValueChange={(next) => {
						setChoice(next);
						onChange(next === "custom" ? "" : next);
					}}
				>
					<SelectTrigger size="sm" className={cn(QUIET_SELECT, "shrink-0")} aria-label={label} data-quiet="">
						<SelectValue />
					</SelectTrigger>
					<SelectContent position="popper" align="end">
						{[...presets, { id: "custom", label: t("settings.plugins.mirrorCustom") }].map((preset) => (
							<SelectItem key={preset.id} value={preset.id}>
								{preset.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			{choice === "custom" && (
				<Input
					value={value}
					onChange={(e) => onChange(e.target.value)}
					placeholder={placeholder}
					className="mt-2 h-8 font-mono text-xs"
					spellCheck={false}
				/>
			)}
		</div>
	);
}

function megabytes(bytes: number): string {
	return (bytes / 1024 / 1024).toFixed(1);
}

/** Progress of a backend download; indeterminate when the total size is unknown. */
export function DownloadProgress({ received = 0, total }: { received?: number; total?: number }) {
	const { t } = useTranslation();
	return (
		<div className="py-3">
			<div className="h-1.5 overflow-hidden rounded-full bg-muted">
				{total ? (
					<div
						className="h-full origin-left rounded-full bg-primary transition-transform"
						style={{ transform: `scaleX(${Math.min(1, received / total)})` }}
					/>
				) : (
					<div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
				)}
			</div>
			<div className="mt-1.5 text-xs text-muted-foreground tabular-nums">
				{total
					? t("settings.plugins.progress", { received: megabytes(received), total: megabytes(total) })
					: t("settings.plugins.progressUnknown", { received: megabytes(received) })}
			</div>
		</div>
	);
}
