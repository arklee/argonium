import type { GuiHost, Text } from "@argonium/gui-sdk";
import { cn } from "cn";
import { Download, Trash2, Upload } from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import {
	type PetPackage,
	type PetState,
	petPackageFromFiles,
	readPetPackage,
	SkinError,
	writePetPackage,
} from "./package/index.ts";
import { updatePrefs, usePrefs } from "./prefs.ts";
import {
	BUILTIN_SKIN,
	PLUGIN_SKIN,
	SkinView,
	skinStore,
	skinsChanged,
	useRegisteredSkins,
	useSkin,
	useSkinsRevision,
} from "./skin-view.tsx";

const PREVIEW_STATES: PetState[] = ["idle", "working", "attention", "done", "error", "sleep"];
const PACKAGE = /\.(argonpet|zip)$/i;

function baseName(name: string) {
	return name.replace(/\.[^.]+$/, "");
}

/** Skins: pick, import (.argonpet, .zip or loose images), export, delete, and play each state. */
export function SkinSettings({ host }: { host: GuiHost }) {
	const t: Text = host.gui.useT();
	const { skin: selected } = usePrefs();
	const revision = useSkinsRevision();
	const registered = useRegisteredSkins(host);
	const [skins, setSkins] = useState<{ id: string; name: string }[]>([]);
	const [busy, setBusy] = useState(false);
	const [dragging, setDragging] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const { Button } = host.ui;

	// biome-ignore lint/correctness/useExhaustiveDependencies: reload on every import or delete.
	useEffect(() => {
		let live = true;
		skinStore()
			.list()
			.then(
				(list) => live && setSkins(list.sort((a, b) => a.createdAt - b.createdAt)),
				() => live && setSkins([]),
			);
		return () => {
			live = false;
		};
	}, [revision]);

	function explain(error: unknown) {
		if (error instanceof SkinError) {
			host.notify("error", t(`pet.skinErrors.${error.code}`, { detail: error.detail ?? "" }));
		} else {
			host.notify("error", t("pet.skinErrors.unknown"));
		}
	}

	async function importFiles(files: File[]) {
		if (!files.length || busy) return;
		setBusy(true);
		try {
			const single = files.length === 1 ? files[0] : undefined;
			let pkg: PetPackage;
			if (single && PACKAGE.test(single.name)) {
				pkg = await readPetPackage(new Uint8Array(await single.arrayBuffer()), baseName(single.name));
			} else {
				if (files.some((f) => PACKAGE.test(f.name))) throw new SkinError("unsupported_file");
				const read = await Promise.all(
					files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
				);
				pkg = await petPackageFromFiles(read, t("pet.skinUntitled"));
			}
			const id = await skinStore().put(pkg);
			skinsChanged();
			updatePrefs({ skin: id });
			host.notify("success", t("pet.skinImported", { name: pkg.manifest.name }));
		} catch (error) {
			explain(error);
		} finally {
			setBusy(false);
		}
	}

	async function exportSkin(id: string) {
		const stored = await skinStore().get(id);
		if (!stored) return;
		const bytes = writePetPackage(stored.pkg);
		const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "application/zip" }));
		const link = document.createElement("a");
		link.href = url;
		link.download = `${stored.pkg.manifest.name.replace(/[\\/:*?"<>|]+/g, "_") || "pet"}.argonpet`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	async function remove(id: string) {
		await skinStore().remove(id);
		if (selected === id) updatePrefs({ skin: BUILTIN_SKIN });
		skinsChanged();
	}

	const onDrop = (event: DragEvent) => {
		event.preventDefault();
		setDragging(false);
		void importFiles([...event.dataTransfer.files]);
	};

	return (
		<fieldset
			aria-label={t("pet.skin")}
			className={cn("m-0 min-w-0 space-y-3 border-0 px-0 py-3", dragging && "rounded-lg bg-accent/40")}
			onDragOver={(event) => {
				if (![...event.dataTransfer.types].includes("Files")) return;
				event.preventDefault();
				setDragging(true);
			}}
			onDragLeave={() => setDragging(false)}
			onDrop={onDrop}
		>
			<div className="flex items-center justify-between gap-4">
				<div className="min-w-0">
					<div className="text-sm">{t("pet.skin")}</div>
					<div className="mt-0.5 text-xs text-muted-foreground">{t("pet.skinDescription")}</div>
				</div>
				<Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
					<Upload className="size-3.5" />
					{t("pet.importSkin")}
				</Button>
				<input
					ref={input}
					type="file"
					multiple
					hidden
					accept=".argonpet,.zip,.json,image/png,image/gif,image/webp,image/svg+xml"
					onChange={(event) => {
						const files = [...(event.target.files ?? [])];
						event.target.value = "";
						void importFiles(files);
					}}
				/>
			</div>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
				<SkinCard host={host} id={BUILTIN_SKIN} name="Argon" selected={selected === BUILTIN_SKIN} />
				{skins.map((skin) => (
					<SkinCard
						key={skin.id}
						host={host}
						id={skin.id}
						name={skin.name}
						selected={selected === skin.id}
						onExport={() => void exportSkin(skin.id).catch(explain)}
						onRemove={() => void remove(skin.id).catch(explain)}
					/>
				))}
				{registered.map((skin) => (
					<SkinCard
						key={skin.id}
						host={host}
						id={PLUGIN_SKIN + skin.id}
						name={skin.title}
						badge={t("pet.fromExtension")}
						selected={selected === PLUGIN_SKIN + skin.id}
					/>
				))}
			</div>
			<Preview host={host} id={selected} />
		</fieldset>
	);
}

function SkinCard({
	host,
	id,
	name,
	badge,
	selected,
	onExport,
	onRemove,
}: {
	host: GuiHost;
	id: string;
	name: string;
	badge?: string;
	selected: boolean;
	onExport?(): void;
	onRemove?(): void;
}) {
	const t: Text = host.gui.useT();
	const skin = useSkin(id, useRegisteredSkins(host));
	return (
		<div
			className={cn(
				"group relative rounded-xl p-2 ring-1 transition-colors ring-inset",
				selected
					? "bg-foreground/[0.05] ring-2 ring-foreground/70"
					: "ring-foreground/[0.08] hover:bg-foreground/[0.04]",
			)}
		>
			<button
				type="button"
				onClick={() => updatePrefs({ skin: id })}
				aria-pressed={selected}
				className="flex w-full flex-col items-center gap-1.5 outline-none"
			>
				<SkinView skin={skin} state="idle" width={56} height={56} />
				<span className="w-full truncate text-center text-xs">{name}</span>
				{badge && <span className="w-full truncate text-center text-[10px] text-muted-foreground">{badge}</span>}
			</button>
			{(onExport || onRemove) && (
				<div className="absolute top-1 right-1 flex gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
					{onExport && (
						<button
							type="button"
							onClick={onExport}
							title={t("pet.exportSkin")}
							aria-label={t("pet.exportSkin")}
							className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<Download className="size-3" />
						</button>
					)}
					{onRemove && (
						<button
							type="button"
							onClick={onRemove}
							title={t("pet.deleteSkin")}
							aria-label={t("pet.deleteSkin")}
							className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-destructive"
						>
							<Trash2 className="size-3" />
						</button>
					)}
				</div>
			)}
		</div>
	);
}

/** Play the chosen skin's states one by one. */
function Preview({ host, id }: { host: GuiHost; id: string }) {
	const t: Text = host.gui.useT();
	const skin = useSkin(id, useRegisteredSkins(host));
	const [state, setState] = useState<PetState>("idle");
	return (
		<div className="flex items-center gap-4 rounded-xl bg-foreground/[0.04] p-3">
			<div className="flex size-24 shrink-0 items-center justify-center">
				<SkinView skin={skin} state={state} width={88} height={88} />
			</div>
			<div className="min-w-0 flex-1">
				<div className="mb-2 text-xs text-muted-foreground">{t("pet.preview")}</div>
				<div className="flex flex-wrap gap-1.5">
					{PREVIEW_STATES.map((value) => (
						<button
							key={value}
							type="button"
							aria-pressed={state === value}
							onClick={() => setState(value)}
							className={cn(
								"rounded-full border border-transparent bg-foreground/[0.06] px-2.5 py-0.5 text-xs transition-colors",
								state === value ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
							)}
						>
							{t(`pet.mood.${value}`)}
							{value !== "idle" && !skin.manifest.states[value] && (
								<span className="ml-1 opacity-60">{t("pet.fallback")}</span>
							)}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}
