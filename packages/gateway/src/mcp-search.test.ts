import { describe, expect, it } from "vitest";
import { type Candidate, searchMcp } from "./mcp-search.ts";

function tool(server: string, original: string, description = "Manage tickets"): Candidate {
	return {
		name: `mcp__${server}__${original.replace(/\W/g, "_")}`,
		server,
		original,
		description,
		inputSchema: { type: "object" },
	};
}

const read = tool("desk", "read.issue");
const other = tool("work", "read.issue");
const write = tool("desk", "write.issue");
const tools = [read, other, write, tool("work", "close")];

describe("searchMcp", () => {
	it("loads only an exact full or original name, disambiguating across servers", () => {
		expect(searchMcp(tools, { query: read.name }).loaded).toEqual([read.name]);
		expect(searchMcp(tools, { query: write.original }).loaded).toEqual([write.name]);
		const ambiguous = searchMcp(tools, { query: read.original });
		expect(ambiguous.loaded).toEqual([]);
		expect(ambiguous.text).toContain(read.name);
		expect(ambiguous.text).toContain(other.name);
		expect(ambiguous.text).not.toContain(write.name);
		expect(searchMcp(tools, { query: read.original, server: "work" }).loaded).toEqual([other.name]);
	});

	it.each([undefined, " ", "*", "天气预报"])("pages names without loading schemas for %s", (query) => {
		const page = searchMcp(tools, { query, server: "desk", limit: 1 });
		expect(page.loaded).toEqual([]);
		expect(page.text).toContain(`tool_search(query="${read.name}")`);
		expect(page.text).toContain('server="desk"');
		expect(page.text).toContain("offset=1");
		expect(page.text).not.toContain("Manage tickets");
		expect(page.text).not.toContain(write.name);
		const second = searchMcp(tools, { query, server: "desk", offset: 1 });
		expect(second.text).toContain(write.name);
		expect(second.text).not.toContain(other.name);
		expect(second.text).not.toContain("Next page");
	});

	it("ranks by query coverage and searches Unicode descriptions and schema parameters", () => {
		const weather = tool("sky", "report", "天气预报");
		weather.inputSchema = { type: "object", properties: { latitude: { type: "number" } } };
		expect(searchMcp([...tools, weather], { query: "天气预报" }).loaded).toEqual([weather.name]);
		expect(searchMcp([...tools, weather], { query: "latitude" }).loaded).toEqual([weather.name]);
		expect(searchMcp(tools, { query: "write tickets", limit: 1 }).loaded).toEqual([write.name]);
	});

	it("defaults to two matches and caps loads at three", () => {
		const query = "tickets";
		expect(searchMcp(tools, { query }).loaded).toHaveLength(2);
		expect(searchMcp(tools, { query, limit: 100 }).loaded).toHaveLength(3);
	});

	it("keeps one oversized match and resumes at the first skipped result", () => {
		const large = {
			...read,
			description: "tickets\n".repeat(500),
			inputSchema: { type: "object", description: "x".repeat(30000) },
		};
		const pair = [large, other];
		const query = "desk tickets";
		const result = searchMcp(pair, { query });
		expect(result.loaded).toEqual([read.name]);
		expect(result.text).toContain("offset=1");
		expect(result.text.length).toBeLessThan(300);
		expect(searchMcp(pair, { query, offset: 1 }).loaded).toEqual([other.name]);
	});
});
