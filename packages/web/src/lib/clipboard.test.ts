import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { copyClipboardText } from "./clipboard";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/i18n", () => ({ t: (key: string) => key }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it("reports missing clipboard support and rejected writes without claiming success", async () => {
	const copied = vi.fn();
	vi.stubGlobal("navigator", {});
	await copyClipboardText("one", copied);
	vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Denied")) } });
	await copyClipboardText("two", copied);
	expect(copied).not.toHaveBeenCalled();
	expect(toast.error).toHaveBeenCalledTimes(2);
});

it("confirms a completed clipboard write", async () => {
	const copied = vi.fn();
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	await copyClipboardText("你好", copied);
	expect(writeText).toHaveBeenCalledWith("你好");
	expect(copied).toHaveBeenCalledOnce();
	expect(toast.error).not.toHaveBeenCalled();
});
