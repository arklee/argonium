import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { handleDesktopLink, openWebLink } from "./external-links";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/i18n", () => ({ t: (key: string) => key }));
afterEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

const url = "https://example.org/login?code=one-time#return";

it("sends one complete destination to the host, skipping downloads and already handled links", () => {
	class Link {
		href = url;
		target = "_blank";
		download = false;
		hasAttribute(name: string) {
			return name === "download" && this.download;
		}
	}
	const link = new Link();
	const openExternal = vi.fn();
	vi.stubGlobal("window", { argonDesktop: { openExternal } });
	vi.stubGlobal("HTMLAnchorElement", Link);
	const click = () =>
		Object.assign(new Event("click", { cancelable: true }), {
			button: 0,
			composedPath: () => [link],
		}) as unknown as MouseEvent;
	const event = click();
	handleDesktopLink(event);
	expect(event.defaultPrevented).toBe(true);
	handleDesktopLink(event);
	link.download = true;
	handleDesktopLink(click());
	expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
});

it("keeps authorization parameters out of errors and never retries through a popup", async () => {
	const open = vi.fn();
	const openExternal = vi.fn().mockRejectedValue(new Error(url));
	vi.stubGlobal("window", { open, argonDesktop: { openExternal } });
	await openWebLink(url, "sign-in");
	expect(open).not.toHaveBeenCalled();
	expect(toast.error).toHaveBeenCalledWith(
		"common.browserFailed",
		expect.objectContaining({
			action: { label: "common.copySignInLink", onClick: expect.any(Function) },
		}),
	);
});

it("opens a single direct browser tab for HTTP(S) only", async () => {
	const open = vi.fn();
	vi.stubGlobal("window", { open });
	for (const value of ["about:blank", "file:///tmp/test", "invalid", url]) await openWebLink(value);
	expect(open).toHaveBeenCalledExactlyOnceWith(url, "_blank", "noopener,noreferrer");
});
