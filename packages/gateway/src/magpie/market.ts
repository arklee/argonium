import type { PluginDetail, PluginInfo, PluginMarketItem, PluginUpdateInfo } from "@argonium/shared";
import snapshot from "../../vendor/magpie/market.json";

const scope = "@magpie-community/opencode-";
const withdrawn = `${scope}antigravity-auth`;
const heldBack = `${scope}agy-cli-auth`;
const registry = "https://registry.npmjs.org";
const catalog = "https://raw.githubusercontent.com/magpie-community/plugins/main/registry.json";
const packageName = /^@magpie-community\/opencode-[a-z0-9-]+-auth$/;
const exact = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;
declare const Bun: { semver: { order(a: string, b: string): number } };

function version(value: unknown): string {
	if (typeof value !== "string" || !exact.test(value)) return "";
	const prerelease = value.slice(value.indexOf("-") + 1);
	return /(?:^|\.)0\d+(?:\.|$)/.test(prerelease) ? "" : value;
}

export function parse(input: string, allowWithdrawn = false) {
	const spec = input.replace(/^(cursor|workbuddy)(?=@|$)/, `${scope}$1-auth`);
	const at = spec.indexOf("@", 1);
	const name = at < 0 ? spec : spec.slice(0, at);
	const pin = at < 0 ? "" : version(spec.slice(at + 1));
	if (!packageName.test(name) || (at >= 0 && !pin)) {
		throw new Error("Only Magpie community auth package names and exact versions are accepted");
	}
	if (!allowWithdrawn && name === withdrawn) throw new Error("Antigravity has been withdrawn; use agy-tui instead");
	if (!allowWithdrawn && name === heldBack) throw new Error("agy-cli is unavailable on npm; use agy-tui instead");
	return { name, pin };
}

type Listing = {
	package: string;
	name: string;
	kind?: string;
	icon?: string;
	providers?: string[];
	summary?: { en?: string; zh?: string };
};
type Manifest = {
	name?: string;
	version?: string;
	description?: string;
	license?: string;
	homepage?: string;
	repository?: string | { url?: string };
};
type Metadata = Manifest & {
	"dist-tags"?: { latest?: string };
	versions?: Record<string, Manifest>;
	time?: Record<string, string>;
	readme?: string;
};
type Hit = { package: Manifest; downloads?: { weekly?: number } };
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : undefined);
const url = (value?: string) => (value && /^https?:\/\//i.test(value) ? value : undefined);
// A market icon is either a bundled palette name or a picture URL the page can render directly.
function iconFields(value: unknown) {
	const icon = text(value);
	if (!icon || icon.length > 4096) return {};
	return /^(https:\/\/|data:image\/)/i.test(icon) ? { iconUrl: icon } : { icon: icon.slice(0, 64) };
}
const supported = (name?: string): name is string =>
	typeof name === "string" && packageName.test(name) && name !== withdrawn && name !== heldBack;

export class Market {
	private cached?: { until: number; items: Promise<PluginMarketItem[]> };

	constructor(private readonly fetcher: Fetcher) {}

	private async json<T>(url: string): Promise<T> {
		const response = await this.fetcher(url, { signal: AbortSignal.timeout(6000) });
		if (!response.ok) throw new Error(`Registry HTTP ${response.status}`);
		return (await response.json()) as T;
	}

	private async metadata(name: string, pin = "") {
		const data = await this.json<Metadata>(`${registry}/${encodeURIComponent(name)}`);
		const resolved = pin || version(data["dist-tags"]?.latest);
		const pkg = data.versions?.[resolved];
		if (!resolved || !pkg || (data.name && data.name !== name) || (pkg.name && pkg.name !== name)) {
			throw new Error(`Version not found for ${name}`);
		}
		return { data, pkg, resolved };
	}

	async resolve(name: string, pin: string) {
		return (await this.metadata(name, pin)).resolved;
	}

	// One npm search for all cards, not a packument and downloads request per result or keystroke.
	private async discover() {
		const [list, hits] = await Promise.all([
			this.json<{ plugins: Listing[] }>(catalog).catch(() => null),
			this.json<{ objects: Hit[] }>(`${registry}/-/v1/search?size=250&text=magpie-community`).catch(() => null),
		]);
		const items = new Map<string, PluginMarketItem>();
		// Use the upstream bilingual catalog when GitHub is unavailable. Versions always come from npm.
		const listings: Listing[] = Array.isArray(list?.plugins) ? list.plugins : snapshot.plugins;
		for (const row of listings) {
			if (!supported(row?.package) || row.kind) continue;
			items.set(row.package, {
				name: row.package,
				version: "",
				displayName: text(row.name),
				...iconFields(row.icon),
				community: true,
				providers: Array.isArray(row.providers) ? row.providers.filter((p) => typeof p === "string") : undefined,
				summaryEn: text(row.summary?.en),
				summaryZh: text(row.summary?.zh),
			});
		}
		const tui = `${scope}agy-tui-auth`;
		if (!items.has(tui)) {
			items.set(tui, { name: tui, displayName: "Antigravity (agy TUI)", version: "", community: true });
		}
		for (const hit of Array.isArray(hits?.objects) ? hits.objects : []) {
			const pkg = hit?.package;
			if (!supported(pkg?.name) || !version(pkg.version)) continue;
			items.set(pkg.name, {
				...items.get(pkg.name),
				name: pkg.name,
				version: version(pkg.version),
				description: text(pkg.description),
				community: true,
				weekly: typeof hit.downloads?.weekly === "number" ? hit.downloads.weekly : undefined,
			});
		}
		// Most popular first, like magpie's Discover: npm weekly downloads, then the display name.
		const name = (p: PluginMarketItem) => p.displayName || p.name;
		return [...items.values()].sort(
			(a, b) =>
				(b.weekly ?? 0) - (a.weekly ?? 0) ||
				name(a).localeCompare(name(b), undefined, { sensitivity: "base", numeric: true }),
		);
	}

	async search(query: string) {
		if (!this.cached || this.cached.until <= Date.now()) {
			this.cached = { until: Date.now() + 600_000, items: this.discover() };
		}
		const q = query.trim().toLowerCase();
		return (await this.cached.items).filter((p) =>
			[p.name, p.displayName, p.summaryEn, p.summaryZh, p.description, ...(p.providers ?? [])].some((s) =>
				s?.toLowerCase().includes(q),
			),
		);
	}

	async detail(input: string): Promise<PluginDetail> {
		const { name } = parse(input);
		const { data, pkg, resolved } = await this.metadata(name);
		const card = (await this.cached?.items)?.find((p) => p.name === name);
		const repo = pkg.repository ?? data.repository;
		const raw = text(typeof repo === "string" ? repo : repo?.url);
		return {
			...card,
			name,
			version: resolved,
			community: true,
			description: text(pkg.description ?? data.description) || card?.description,
			license: text(pkg.license ?? data.license),
			homepage: url(text(pkg.homepage ?? data.homepage)),
			repository: url(raw?.replace(/^git\+/, "").replace(/\.git$/, "")),
			modified: text(data.time?.[resolved] ?? data.time?.modified),
			readme: text(data.readme)?.slice(0, 16_000),
		};
	}

	async checkUpdates(installed: PluginInfo[]) {
		const updates: PluginUpdateInfo[] = [];
		const check = async ({ spec }: PluginInfo) => {
			const { name, pin: currentVersion } = parse(spec, true);
			const latestVersion = supported(name) ? await this.resolve(name, "").catch(() => "") : "";
			const hasUpdate = !!latestVersion && Bun.semver.order(latestVersion, currentVersion) > 0;
			return { spec, name, currentVersion, latestVersion, hasUpdate };
		};
		const managed = installed.filter((p) => p.managed);
		for (let i = 0; i < managed.length; i += 4) {
			updates.push(...(await Promise.all(managed.slice(i, i + 4).map(check))));
		}
		return { checkedAt: new Date().toISOString(), updates };
	}
}
