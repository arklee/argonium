import { afterEach, describe, expect, it } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "@/i18n";
import { formatTokens, sessionTitle } from "./format";

it("uses the link text in compact titles and leaves explicit names intact for editing", () => {
	const session = { name: "在 [页面](src/a(1).css#L3) 中查看 [UI]", firstMessage: "阅读 [说明](README.md)\n第二段" };
	expect(sessionTitle(session)).toBe("在 页面 中查看 [UI]");
	expect(session.name).toContain("src/a(1).css");
	expect(sessionTitle({ firstMessage: session.firstMessage })).toBe("阅读 说明");
});

describe("formatTokens", () => {
	const initialPreference = getLanguagePreference();

	afterEach(async () => {
		await setLanguagePreference(initialPreference);
	});

	it.each(["en", "zh-CN"] as const)("uses K/M units when language is %s", async (lang) => {
		await setLanguagePreference(lang);
		expect(formatTokens(0)).toBe("0");
		expect(formatTokens(950)).toBe("950");
		expect(formatTokens(1500)).toBe("1.5K");
		expect(formatTokens(12_345)).toBe("12K");
		expect(formatTokens(200_000)).toBe("200K");
		expect(formatTokens(1_250_000)).toBe("1.3M");
	});
});
