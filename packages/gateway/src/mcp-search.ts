import { searchCatalog } from "@earendil-works/pi-codemode/discovery";

export interface Candidate {
	name: string;
	server: string;
	original: string;
	description: string;
	inputSchema: Record<string, unknown>;
}

// Roughly 3k tokens of JSON. Always allow the first match so even large tools are reachable.
const schemaBudget = 9000;

export function searchMcp(
	tools: Candidate[],
	options: { query?: string; server?: string; offset?: number; limit?: number },
): { text: string; loaded: string[] } {
	const query = options.query?.trim();
	const server = options.server?.trim();
	const pool = server ? tools.filter((tool) => tool.server === server) : tools;
	const offset = Math.max(0, Math.trunc(options.offset ?? 0));
	const limit = Math.max(1, Math.trunc(options.limit ?? 20));
	const loaded: string[] = [];
	const lines: string[] = [];

	function browse(entries: Candidate[], heading: string) {
		const page = entries.slice(offset, offset + Math.min(limit, 40));
		lines.push(`${heading} (${entries.length} tools). No schemas loaded.`);
		for (const tool of page) lines.push(`${tool.server}: ${tool.name}`);
		if (offset + page.length < entries.length) lines.push(`Next page: repeat with offset=${offset + page.length}.`);
		else if (offset && !page.length) lines.push("Start again with offset=0.");
		const example = page[0] ?? entries[0];
		if (example) {
			lines.push(
				`Load by full name: tool_search(query="${example.name}"). Filter with server=${JSON.stringify(example.server)}.`,
			);
		} else if (server) {
			lines.push("Omit server to browse all servers.");
		}
		return { text: lines.join("\n"), loaded };
	}

	if (!query || query === "*") return browse(pool, "MCP catalog");
	const full = pool.find((tool) => tool.name === query);
	const exact = full ? [full] : pool.filter((tool) => tool.original === query);
	if (exact.length > 1) return browse(exact, "Ambiguous tool name");

	const count = Math.min(options.limit === undefined ? 2 : limit, 3);
	const matches = exact.length ? exact : searchCatalog({ tools: pool, namespaces: [] }, query, offset + count + 1);
	if (!matches.length) return browse(pool, "No matches; browsing MCP catalog");
	let remaining = schemaBudget;
	for (const tool of matches.slice(offset, offset + count)) {
		remaining -= JSON.stringify(tool.inputSchema).length;
		if (remaining < 0 && loaded.length) break;
		loaded.push(tool.name);
		const description = tool.description?.replace(/\s+/g, " ").trim() ?? "";
		lines.push(`Loaded ${tool.name}: ${description.length > 140 ? `${description.slice(0, 139)}…` : description}`);
	}
	const next = offset + loaded.length;
	if (!loaded.length) lines.push("No more matches. Start again with offset=0.");
	else if (next < matches.length) lines.push(`More matches: repeat with offset=${next}.`);
	return { text: lines.join("\n"), loaded };
}
