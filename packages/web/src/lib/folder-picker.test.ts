import type { DirEntry } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import {
	filterAndRankDirs,
	folderName,
	pathCrumbs,
	scoreFolderMatch,
	splitFolderInput,
	withTrailingSeparator,
} from "./folder-picker";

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

describe("pathCrumbs", () => {
	const labels = (path: string, home?: string) => pathCrumbs(path, home).map((crumb) => crumb.label);
	const paths = (path: string, home?: string) => pathCrumbs(path, home).map((crumb) => crumb.path);

	it("starts at the home folder for paths inside it", () => {
		expect(labels("/Users/ark/Code/app", "/Users/ark")).toEqual(["~", "Code", "app"]);
		expect(paths("/Users/ark/Code/app", "/Users/ark")).toEqual([
			"/Users/ark",
			"/Users/ark/Code",
			"/Users/ark/Code/app",
		]);
		expect(labels("/Users/ark", "/Users/ark")).toEqual(["~"]);
	});
	it("starts at the root elsewhere, and does not mistake a sibling for the home folder", () => {
		expect(labels("/", "/Users/ark")).toEqual(["/"]);
		expect(paths("/var/log", "/Users/ark")).toEqual(["/", "/var", "/var/log"]);
		expect(labels("/Users/arkady/x", "/Users/ark")).toEqual(["/", "Users", "arkady", "x"]);
	});
	it("handles Windows drives and shares", () => {
		expect(labels("C:\\", "C:\\Users\\ark")).toEqual(["C:"]);
		expect(paths("D:\\work\\app", "C:\\Users\\ark")).toEqual(["D:\\", "D:\\work", "D:\\work\\app"]);
		expect(labels("c:\\users\\ark\\Code", "C:\\Users\\ark")).toEqual(["~", "Code"]);
		expect(paths("\\\\nas\\share\\repo")).toEqual(["\\\\nas\\share", "\\\\nas\\share\\repo"]);
	});
});

describe("folderName", () => {
	it("names the folder a path points at", () => {
		expect(folderName("/Users/ark/Code/app")).toBe("app");
		expect(folderName("C:\\work\\app\\")).toBe("app");
		expect(folderName("/")).toBe("/");
	});
});
