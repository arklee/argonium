import type { DirEntry } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { filterAndRankDirs, scoreFolderMatch, splitFolderInput, withTrailingSeparator } from "./folder-picker";

describe("splitFolderInput", () => {
	it("splits POSIX, home, Windows and filter-only inputs", () => {
		expect(splitFolderInput("", "/Users/ark/Code")).toEqual({ dir: "/Users/ark/Code", filter: "" });
		expect(splitFolderInput("argon", "/Users/ark/Code")).toEqual({ dir: "/Users/ark/Code", filter: "argon" });
		expect(splitFolderInput("~", "/Users/ark/Code")).toEqual({ dir: "~", filter: "" });
		expect(splitFolderInput("~/Code/", "/Users/ark")).toEqual({ dir: "~/Code", filter: "" });
		expect(splitFolderInput("~/Code/arg", "/Users/ark")).toEqual({ dir: "~/Code", filter: "arg" });
		expect(splitFolderInput("/Users/ark/Code/arg")).toEqual({ dir: "/Users/ark/Code", filter: "arg" });
		expect(splitFolderInput("/foo")).toEqual({ dir: "/", filter: "foo" });
		expect(splitFolderInput("/")).toEqual({ dir: "/", filter: "" });
		expect(splitFolderInput("C:\\Users\\ark\\")).toEqual({ dir: "C:\\Users\\ark", filter: "" });
		expect(splitFolderInput("C:\\")).toEqual({ dir: "C:\\", filter: "" });
		expect(splitFolderInput("C:\\foo")).toEqual({ dir: "C:\\", filter: "foo" });
	});
});

describe("withTrailingSeparator", () => {
	it("appends the platform separator when missing", () => {
		expect(withTrailingSeparator("/Users/ark/Code")).toBe("/Users/ark/Code/");
		expect(withTrailingSeparator("/")).toBe("/");
		expect(withTrailingSeparator("C:\\Users\\ark")).toBe("C:\\Users\\ark\\");
		expect(withTrailingSeparator("C:\\")).toBe("C:\\");
	});
});

describe("filterAndRankDirs", () => {
	const dir = (name: string): DirEntry => ({ name, path: `/code/${name}`, isDir: true });
	const entries = [dir("my-argon-tool"), dir("argon"), dir("argon-desktop"), dir("alpha-r-g-o-n"), dir("other")];

	it("orders exact > prefix > substring > subsequence and highlights matched indices", () => {
		const ranked = filterAndRankDirs(entries, "argon");
		expect(ranked.map((r) => r.entry.name)).toEqual(["argon", "argon-desktop", "my-argon-tool", "alpha-r-g-o-n"]);
		expect(scoreFolderMatch("my-argon", "arg")).toEqual({ score: 2, indices: [3, 4, 5] });
		expect(scoreFolderMatch("argon-desktop", "ad")).toEqual({ score: 3, indices: [0, 6] });
		expect(scoreFolderMatch("other", "zzz")).toBeNull();
	});
});
