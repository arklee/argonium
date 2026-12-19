import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/stores/app", () => ({ useApp: vi.fn() }));
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

it("offers local actions without SSH management, then rechecks authority on every operation", async () => {
	const shell = {
		isLocalGateway: vi.fn(() => true),
		openPath: vi.fn(),
		showItemInFolder: vi.fn(),
		trashItem: vi.fn(),
		pickDirectory: vi.fn().mockResolvedValue("/project"),
	};
	vi.stubGlobal("window", { argonDesktop: shell });
	const { localFiles, useDesktop } = await import("./desktop");
	const state = useDesktop.getState();
	expect(state.available).toBe(false);
	expect(localFiles(state)?.trashItem).toBe(shell.trashItem);
	expect(await state.openLocalPath("/note")).toBe(true);
	expect(await state.revealLocalPath("/note")).toBe(true);
	expect(await state.pickLocalDirectory()).toBe("/project");
	await state.trashLocalPath("/note");

	shell.isLocalGateway.mockReturnValue(false);
	expect(localFiles(state)).toBeUndefined();
	expect(await state.openLocalPath("/note")).toBe(false);
	expect(await state.revealLocalPath("/note")).toBe(false);
	expect(await state.pickLocalDirectory()).toBeUndefined();
	await expect(state.trashLocalPath("/note")).rejects.toThrow("local environment");
	for (const method of [shell.openPath, shell.showItemInFolder, shell.pickDirectory, shell.trashItem])
		expect(method).toHaveBeenCalledOnce();
});

it("keeps interactive downloads separate from local path access", async () => {
	const saveFile = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
	vi.stubGlobal("window", { argonDesktop: { saveFile, isLocalGateway: () => false } });
	const { localFiles, useDesktop } = await import("./desktop");
	const { saveDownload } = await import("@/lib/download");
	expect(localFiles(useDesktop.getState())).toBeUndefined();
	const file = { name: "remote.bin", mimeType: "application/octet-stream", data: "AP8=" };
	expect(await saveDownload(file)).toBe("cancelled");
	expect(await saveDownload(file)).toBe("saved");
	expect(saveFile).toHaveBeenCalledWith(file.name, file.data);
});
