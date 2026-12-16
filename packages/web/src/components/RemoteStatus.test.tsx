import type { DesktopRemoteStatus, DesktopRuntimeInfo } from "@argonium/shared";
import i18n from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { consentFor, plannedSteps, RemoteStatusCard } from "./RemoteStatus";

const state = vi.hoisted(() => ({
	desktop: {} as Record<string, unknown>,
}));

vi.mock("@/stores/desktop", () => ({
	useDesktop: (selector?: (s: unknown) => unknown) => (selector ? selector(state.desktop) : state.desktop),
	useActiveConnection: () => ({ id: "ssh:1", kind: "ssh", label: "gpu-box", alias: "gpu-box" }),
}));
vi.mock("@/stores/app", () => ({
	useApp: (selector: (s: unknown) => unknown) => selector({ sessions: [], connection: { status: "failed" } }),
}));
vi.mock("@/components/EnvironmentSwitcher", () => ({ EnvironmentSwitcher: () => null }));

const runtime: DesktopRuntimeInfo = {
	updateAvailable: true,
	available: { version: "0.2.0", size: 90_000_000 },
	installedVersion: "0.1.0",
	remoteVersion: "0.1.0",
};

function render(remote: Partial<DesktopRemoteStatus>, link?: unknown): string {
	state.desktop = {
		remote: { connectionId: "ssh:1", blocking: true, interrupts: false, versions: {}, ...remote },
		runtime,
		link,
		update: { source: "github" },
		fix: vi.fn(),
		switchTo: vi.fn(),
		remoteLog: vi.fn(),
		setUpdatePreferences: vi.fn(),
		install: undefined,
	};
	return renderToStaticMarkup(<RemoteStatusCard />);
}

describe("RemoteStatusCard", () => {
	beforeAll(async () => {
		await i18n.changeLanguage("en");
	});

	it.each([
		[
			{ issue: "not_installed", remedy: "install", download: { version: "0.2.0", size: 90_000_000 } },
			"Download and install",
		],
		[{ issue: "not_installed", remedy: "install" }, "Install and connect"],
		[{ issue: "incompatible", remedy: "update_restart", upgrade: "remote", interrupts: true }, "Update and restart"],
		[{ issue: "incompatible", remedy: "update_app", upgrade: "desktop" }, "Update this app"],
		[{ issue: "stuck", remedy: "force_restart", failure: "unreachable", interrupts: true }, "Force restart"],
		[{ issue: "broken", remedy: "repair", interrupts: true }, "Repair"],
		[{ issue: "unsupported" }, "cannot run Argonium"],
		[{ issue: "ssh", remedy: "retry", failure: "auth" }, "SSH authentication failed"],
	] as const)("renders %o with one primary action and no raw keys", (remote, text) => {
		const html = render(remote as Partial<DesktopRemoteStatus>);
		expect(html).toContain(text);
		expect(html).not.toMatch(/remote\.[a-z]/);
	});

	it("shows the step list while a fix runs and the failed step afterwards", () => {
		const running = render({
			issue: "stuck",
			remedy: "force_restart",
			progress: { remedy: "repair", step: "uploading" },
		});
		expect(running).toContain("Repairing Argonium on gpu-box");
		expect(running).toContain("Uploading to the host");
		expect(running).not.toContain("Force restart</button>");
		const failed = render({
			issue: "stuck",
			remedy: "force_restart",
			failed: { step: "force_stopping", message: "Stop not confirmed" },
		});
		expect(failed).toContain("Stop not confirmed");
		expect(failed).not.toMatch(/remote\.[a-z]/);
	});
});

describe("remedy plans", () => {
	it("installs before stopping, and only when needed", () => {
		expect(plannedSteps("update_restart", runtime, true)).toEqual([
			"probing",
			"downloading",
			"uploading",
			"installing",
			"stopping",
			"starting",
			"connecting",
		]);
		expect(plannedSteps("force_restart", { ...runtime, installedVersion: "0.2.0" }, false)).toEqual([
			"probing",
			"force_stopping",
			"starting",
			"connecting",
		]);
		expect(plannedSteps("repair", runtime, false)).toEqual([
			"probing",
			"force_stopping",
			"uploading",
			"installing",
			"starting",
			"connecting",
		]);
	});
	it("asks for exactly the consents a remedy needs", () => {
		const status = { connectionId: "x", blocking: true, interrupts: true, versions: {} };
		expect(consentFor("install", status)).toEqual({});
		expect(consentFor("install", { ...status, download: { version: "1", size: 1 } })).toEqual({ download: true });
		expect(consentFor("update_restart", status)).toEqual({ interrupt: true });
		expect(consentFor("force_restart", status)).toEqual({ interrupt: true, force: true });
		expect(
			consentFor(
				"repair",
				{ ...status, remedy: "force_restart" },
				{
					status: "up_to_date",
					updateAvailable: false,
					available: { version: "0.2.0", size: 10 },
				},
			),
		).toEqual({ download: true, interrupt: true, force: true });
	});
});
