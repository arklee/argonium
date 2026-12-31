import type { ArgonDesktopBridge, ConnectionState, EnvironmentInfo } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { automationFeatures } from "./host-features";

const connection: ConnectionState = {
	status: "connected",
	environment: {} as EnvironmentInfo,
	capabilities: ["skydive.offer"],
};

function shell(edition: "desktop" | "client", local: boolean, managed: boolean): ArgonDesktopBridge {
	return {
		edition,
		managed,
		isLocalGateway: () => local,
		overlays: { open: vi.fn(), workArea: vi.fn(), showMain: vi.fn() },
		skydivePointer: { approve: vi.fn(), commit: vi.fn(), cancel: vi.fn() },
		setTheme: vi.fn(),
		saveFile: vi.fn(),
		openPath: vi.fn(),
	};
}

it("a welcome frame cannot turn a browser into Desktop", () => {
	const features = automationFeatures(connection);
	expect(features.edition).toBe("web");
	expect(features.files).toBeUndefined();
	expect(features.skydive).toBe(false);
	expect(features.pointer).toBeUndefined();
});

it.each([
	["client", false, false, false, false],
	["client", true, true, false, false],
	["desktop", false, true, false, false],
	["desktop", true, false, true, false],
	["desktop", true, true, true, true],
] as const)(
	"checks %s local=%s managed=%s separately from shell features",
	(edition, local, managed, paths, automation) => {
		const host = shell(edition, local, managed);
		const features = automationFeatures(connection, host);
		expect(features.overlays).toBe(host.overlays);
		expect(features.saveFile).toBe(host.saveFile);
		expect(!!features.files?.openPath).toBe(paths);
		expect(features.skydive).toBe(automation);
		expect(!!features.pointer).toBe(automation);
	},
);

it("requires the current gateway capability and keeps pointer support optional", () => {
	const host = shell("desktop", true, true);
	expect(automationFeatures(undefined, host).skydive).toBe(false);
	expect(automationFeatures({ status: "connecting", attempt: 1 }, host).skydive).toBe(false);
	expect(automationFeatures({ ...connection, capabilities: [] }, host).pointer).toBeUndefined();
	const guide = automationFeatures(connection, { ...host, skydivePointer: undefined });
	expect(guide.skydive).toBe(true);
	expect(guide.pointer).toBeUndefined();
});
