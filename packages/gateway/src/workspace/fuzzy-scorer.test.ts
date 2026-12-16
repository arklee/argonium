import { describe, expect, it } from "vitest";
import { compareItemScores, type Item, prepareQuery, scoreFuzzy, scoreItemFuzzy } from "./fuzzy-scorer.ts";

const item = (path: string): Item => {
	const i = path.lastIndexOf("/");
	return { path, label: path.slice(i + 1), description: i < 0 ? "" : path.slice(0, i) };
};
describe("VS Code file scorer", () => {
	it("scores case, separators, positions and contiguous matches", () => {
		const values = ["HelLo-World", "hello-world", "HW", "hw", "H", "h", "W", "Ld", "ld", "w", "L", "l", "4"].map(
			(q) => scoreFuzzy("HelLo-World", q, q.toLowerCase())[0],
		);
		expect(values).toEqual([...values].sort((a, b) => b - a));
		expect(scoreFuzzy("a\\b", "a/b", "a/b")).toEqual([36, [0, 1, 2]]);
		expect(scoreFuzzy("abc", "ac", "ac")).toEqual([12, [0, 2]]);
		expect(scoreFuzzy("HelLo-World", "HW", "hw", false)[0]).toBe(0);
	});
	it("scores file labels, paths, and AND query pieces", () => {
		const file = item("xyz/some/path/someFile123.txt");
		const score = (q: string) => scoreItemFuzzy(file, prepareQuery(q));
		expect(score(file.path).score).toBe(1 << 18);
		expect(score("sF").labelMatch).toEqual([
			{ start: 0, end: 1 },
			{ start: 4, end: 5 },
		]);
		expect(score("xyz123").descriptionMatch).toEqual([{ start: 0, end: 3 }]);
		expect(score('"sF"').score).toBe(0);
		expect(score("xyz some")).toEqual(score("some xyz"));
		expect(score("xyz missing").score).toBe(0);
	});
	it("orders short prefixes and path matches", () => {
		const sort = (paths: string[], q: string) => {
			const query = prepareQuery(q);
			return paths
				.map(item)
				.sort((a, b) => compareItemScores(a, b, scoreItemFuzzy(a, query), scoreItemFuzzy(b, query), query))
				.map((x) => x.path);
		};
		expect(sort(["src/windowActions.ts", "src/window.ts"], "window node").length).toBe(2);
		expect(sort(["src/windowActions.ts", "src/window.ts"], "window")[0]).toBe("src/window.ts");
		expect(sort(["djangosite/ufrela/def.py", "djangosite/urls/default.py"], "url/def")[0]).toBe(
			"djangosite/urls/default.py",
		);
	});
});
