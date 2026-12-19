import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { lazyFeature } from "./lazyFeature";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("renders a preloaded panel on the first render without a Suspense fallback", async () => {
	const load = vi.fn(async () => ({ title }: { title: string }) => <nav>{title}</nav>);
	const Panel = lazyFeature(load);
	await Promise.all([Panel.preload(), Panel.preload()]);

	// Static rendering exposes the first frame: it cannot wait for effects or a suspended child.
	expect(renderToStaticMarkup(<Panel title="Settings" />)).toBe("<nav>Settings</nav>");
	expect(load).toHaveBeenCalledTimes(1);
});

it("allows another load after a failed preload", async () => {
	const load = vi.fn(async () => () => <nav />).mockRejectedValueOnce(new Error("offline"));
	const Panel = lazyFeature(load);
	await Panel.preload();
	expect(renderToStaticMarkup(<Panel />)).toContain("common.loading");
	await Panel.preload();
	expect(renderToStaticMarkup(<Panel />)).toBe("<nav></nav>");
	expect(load).toHaveBeenCalledTimes(2);
});
