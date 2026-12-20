import { Check, Plus, Trash2, Upload } from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
	type ColorScheme,
	DEFAULT_DARK_SCHEME_ID,
	DEFAULT_LIGHT_SCHEME_ID,
	type SchemePolarity,
} from "@/lib/color-schemes";
import { parseImportedScheme } from "@/lib/scheme-import";
import {
	addCustomScheme,
	removeCustomScheme,
	setSchemePreference,
	useAllSchemes,
	useResolvedTheme,
	useSchemePreferences,
	useThemePreference,
} from "@/lib/theme";
import { cn } from "@/lib/utils";

function SchemeSwatch({ scheme }: { scheme: ColorScheme }) {
	const [bg, sidebar, primary, fg] = scheme.preview;
	const border = scheme.tokens?.border ?? (scheme.polarity === "dark" ? "#29292c" : "#e7e7e3");
	const card = scheme.tokens?.card ?? (scheme.polarity === "dark" ? "#1d1d1f" : "#ffffff");
	const accent = scheme.tokens?.ring ?? primary;
	return (
		<div className="flex h-11 w-full overflow-hidden rounded-md border" style={{ borderColor: border }}>
			<div className="flex w-1/4 flex-col gap-1 p-1.5" style={{ backgroundColor: sidebar }}>
				<span className="h-1 w-full rounded-full opacity-40" style={{ backgroundColor: fg }} />
				<span className="h-1 w-3/4 rounded-full opacity-20" style={{ backgroundColor: fg }} />
				<span className="mt-auto h-1.5 w-1.5 rounded-full" style={{ backgroundColor: accent }} />
			</div>
			<div className="flex flex-1 flex-col justify-between p-1.5" style={{ backgroundColor: bg }}>
				<div className="rounded px-1.5 py-1" style={{ backgroundColor: card, boxShadow: `inset 0 0 0 1px ${border}` }}>
					<div className="flex flex-col gap-1">
						<span className="h-1 w-3/4 rounded-full opacity-80" style={{ backgroundColor: fg }} />
						<span className="h-1 w-1/2 rounded-full opacity-35" style={{ backgroundColor: fg }} />
					</div>
				</div>
				<span className="h-2 w-6 self-end rounded-full" style={{ backgroundColor: primary }} />
			</div>
		</div>
	);
}

function PolarityGrid({
	polarity,
	schemes,
	selectedId,
	activeNow,
	showHeading,
}: {
	polarity: SchemePolarity;
	schemes: ColorScheme[];
	selectedId: string;
	activeNow?: boolean;
	showHeading: boolean;
}) {
	const { t } = useTranslation();
	const heading = polarity === "light" ? t("settings.general.schemeLight") : t("settings.general.schemeDark");

	return (
		<div className="py-3">
			{showHeading && (
				<div className="mb-2 flex items-center gap-2">
					<span className="text-xs font-medium text-muted-foreground">{heading}</span>
					{activeNow && (
						<span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
							{t("settings.general.schemeActive")}
						</span>
					)}
				</div>
			)}
			<div className="grid grid-cols-2 gap-2 @md/settings:grid-cols-3">
				{schemes.map((scheme) => {
					const selected = scheme.id === selectedId;
					const label =
						scheme.id === DEFAULT_LIGHT_SCHEME_ID || scheme.id === DEFAULT_DARK_SCHEME_ID
							? t("settings.general.schemeDefault")
							: scheme.name;
					return (
						<div key={scheme.id} className="group relative">
							<button
								type="button"
								aria-pressed={selected}
								onClick={() => setSchemePreference(polarity, scheme.id)}
								className={cn(
									"flex w-full flex-col rounded-xl bg-card p-2.5 text-left shadow-[0_1px_2px_rgb(0_0_0/0.025)] ring-1 transition-[box-shadow,transform] duration-150 outline-none hover:bg-card hover:shadow-[0_4px_12px_-4px_rgb(0_0_0/0.08)] active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-ring/60",
									selected ? "ring-[1.5px] ring-primary/70" : "ring-foreground/[0.06] dark:ring-white/[0.08]",
								)}
							>
								<SchemeSwatch scheme={scheme} />
								<div className="mt-1.5 flex w-full items-center justify-between gap-1">
									<span className="truncate text-xs font-medium">{label}</span>
									{selected && <Check className="size-3.5 shrink-0 text-primary" />}
								</div>
							</button>
							{scheme.custom && (
								<button
									type="button"
									aria-label={t("settings.general.removeScheme", { name: scheme.name })}
									title={t("common.remove")}
									onClick={() => removeCustomScheme(scheme.id)}
									className="absolute top-1.5 right-1.5 rounded bg-background/85 p-1 text-muted-foreground opacity-0 shadow-xs backdrop-blur-xs transition-opacity group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100"
								>
									<Trash2 className="size-3" />
								</button>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

export function ColorSchemeGroup() {
	const { t } = useTranslation();
	const themePreference = useThemePreference();
	const resolvedTheme = useResolvedTheme();
	const schemePrefs = useSchemePreferences();
	const allSchemes = useAllSchemes();
	const [importOpen, setImportOpen] = useState(false);

	const lightSchemes = useMemo(() => allSchemes.filter((s) => s.polarity === "light"), [allSchemes]);
	const darkSchemes = useMemo(() => allSchemes.filter((s) => s.polarity === "dark"), [allSchemes]);

	return (
		<section className="mb-7 last:mb-0">
			<div className="flex min-h-7 items-center justify-between gap-3 px-0.5 pb-2">
				<h3 className="text-[12.5px] font-medium text-muted-foreground">{t("settings.general.colorScheme")}</h3>
				<Button variant="ghost" size="xs" onClick={() => setImportOpen(true)}>
					<Plus />
					{t("settings.general.importScheme")}
				</Button>
			</div>
			<div className="divide-y divide-foreground/[0.06]">
				{themePreference !== "dark" && (
					<PolarityGrid
						polarity="light"
						schemes={lightSchemes}
						selectedId={schemePrefs.light}
						activeNow={themePreference === "system" && resolvedTheme === "light"}
						showHeading={themePreference === "system"}
					/>
				)}
				{themePreference !== "light" && (
					<PolarityGrid
						polarity="dark"
						schemes={darkSchemes}
						selectedId={schemePrefs.dark}
						activeNow={themePreference === "system" && resolvedTheme === "dark"}
						showHeading={themePreference === "system"}
					/>
				)}
			</div>
			<ImportSchemeDialog open={importOpen} onOpenChange={setImportOpen} />
		</section>
	);
}

const SAMPLE_PLACEHOLDER = `name: "Everforest Dark"
variant: "dark"
palette:
  base00: "#2d353b"
  base01: "#343f44"
  base02: "#3d484d"
  base03: "#859289"
  base04: "#9da9a0"
  base05: "#d3c6aa"
  base06: "#e6e0d0"
  base07: "#fdf6e3"
  base08: "#e67e80"
  base09: "#e69875"
  base0A: "#dbbc7f"
  base0B: "#a7c080"
  base0C: "#83c092"
  base0D: "#7fbbb3"
  base0E: "#d699b6"
  base0F: "#9da9a0"`;

function ImportSchemeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const { t } = useTranslation();
	const themePreference = useThemePreference();
	const allSchemes = useAllSchemes();
	const [rawText, setRawText] = useState("");
	const fileInputRef = useRef<HTMLInputElement>(null);

	const parsed = useMemo(() => {
		if (!rawText.trim()) return undefined;
		return parseImportedScheme(
			rawText,
			allSchemes.map((s) => s.id),
		);
	}, [rawText, allSchemes]);

	const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		try {
			setRawText(await file.text());
		} catch {
			toast.error(t("settings.general.importSchemeError.read"));
		}
	};

	const handleConfirm = () => {
		if (!parsed?.ok) return;
		const saved = addCustomScheme(parsed.scheme, true);
		setRawText("");
		onOpenChange(false);
		if (themePreference !== "system" && themePreference !== saved.polarity) {
			const mode = t(saved.polarity === "dark" ? "settings.general.themeDark" : "settings.general.themeLight");
			toast.info(t("settings.general.importSchemeOtherMode", { name: saved.name, mode }));
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) setRawText("");
				onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{t("settings.general.importSchemeTitle")}</DialogTitle>
					<DialogDescription>{t("settings.general.importSchemeDescription")}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<div className="flex items-center justify-between gap-2">
						<span className="text-xs text-muted-foreground">{t("settings.general.importSchemeFormats")}</span>
						<Button type="button" variant="outline" size="xs" onClick={() => fileInputRef.current?.click()}>
							<Upload />
							{t("settings.general.importSchemeFile")}
						</Button>
						<input
							ref={fileInputRef}
							type="file"
							accept=".json,.yaml,.yml,.txt"
							className="hidden"
							onChange={(e) => void handleFile(e)}
						/>
					</div>
					<Textarea
						value={rawText}
						onChange={(e) => setRawText(e.target.value)}
						placeholder={SAMPLE_PLACEHOLDER}
						className="h-44 resize-none font-mono text-xs"
						spellCheck={false}
					/>
					{parsed?.ok && (
						<div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-2.5">
							<div className="w-24 shrink-0">
								<SchemeSwatch scheme={parsed.scheme} />
							</div>
							<div className="min-w-0 flex-1">
								<div className="truncate text-sm font-medium">{parsed.scheme.name}</div>
								<div className="text-xs text-muted-foreground">
									{parsed.scheme.polarity === "dark"
										? t("settings.general.themeDark")
										: t("settings.general.themeLight")}
								</div>
							</div>
						</div>
					)}
					{parsed && !parsed.ok && (
						<p className="text-xs text-destructive">{t(`settings.general.importSchemeError.${parsed.error}`)}</p>
					)}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button type="button" disabled={!parsed?.ok} onClick={handleConfirm}>
						{t("settings.general.importSchemeConfirm")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
