import { parseMarkdownIntoBlocks } from "streamdown";
import { describe, expect, it } from "vitest";
import { stableTail, streamingBlocks } from "./stream-blocks";

describe("streaming blocks", () => {
	it("keeps the settled prefix and replaces a rewritten tail without losing text", () => {
		const split = streamingBlocks();
		const source = [
			"## 中文",
			"第一段",
			"列表\n\n- a\n- b",
			"```ts\nconsole.log('x')\n\n// more\n```",
			"|名称|数字|\n|---|---|\n|a|1|\n|b|2|",
			"[文件](file:///x.ts#L1)",
		].join("\n\n");
		for (let i = 1; i < source.length; i++) {
			const next = source.slice(0, i);
			expect(split(next)).toEqual(parseMarkdownIntoBlocks(next));
		}
		expect(split("已重写\n\n全新分支")).toEqual(["已重写\n\n", "全新分支"]);
	});
	it("leaves references intact for the final pass and holds partial table cells only during streaming", () => {
		const split = streamingBlocks();
		const text = "看这里[^1]\n\n[^1]: 解释";
		expect(split(text).join("")).toBe(text);
		const table = "|键|值|\n|--|--|\n|甲|0|\n";
		expect(stableTail(`${table}|乙|123`)).toBe(table);
		expect(stableTail(`${table}|乙|123|\n`)).toBe(`${table}|乙|123|\n`);
		expect(stableTail("a\n| b")).toBe("a\n| b");
	});
});
