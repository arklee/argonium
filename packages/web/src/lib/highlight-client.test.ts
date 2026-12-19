import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HighlightedCode } from "@/components/HighlightedCode";
import { HighlightClient, highlighter } from "./highlight-client";
import { type HighlightOutput, type HighlightRequest, highlightBlocks } from "./highlight-types";
import { settledCode } from "./syntax-highlight";
import { getShikiThemes } from "./theme";

const result: HighlightOutput = { tokens: [[{ content: "x", offset: 0 }]] };
function request(text: string): HighlightRequest {
	return { blocks: highlightBlocks(text), language: "ts", themes: ["github-light", "github-dark"] };
}

const workers: TestWorker[] = [];
class TestWorker {
	constructor() {
		workers.push(this);
	}
	postMessage = vi.fn();
	terminate = vi.fn();
	onmessage?: (event: { data?: HighlightOutput }) => void;
	onerror?: () => void;
}

describe("highlight scheduling", () => {
	let client: HighlightClient;
	beforeEach(() => {
		workers.length = 0;
		vi.stubGlobal("Worker", TestWorker);
		client = new HighlightClient();
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it("starts lazily, shares work and removes abandoned requests", async () => {
		expect(workers).toHaveLength(0);
		const stale = vi.fn(),
			current = vi.fn();
		const cold = client.prepare(request("x"));
		expect(workers).toHaveLength(0);
		const cancel = cold.subscribe!(stale);
		client.prepare(request("x")).subscribe!(current);
		cancel();
		client.prepare(request("y")).subscribe!(stale)();
		const worker = workers[0]!;
		worker.onmessage!({ data: result });
		expect(stale).not.toHaveBeenCalled();
		expect(current).toHaveBeenCalledWith(result);
		expect(client.prepare(request("x"))).toEqual({ result, subscribe: undefined });
		cold.subscribe!(stale)();
		cold.subscribe!(current);
		await Promise.resolve();
		expect(stale).not.toHaveBeenCalled();
		expect(current).toHaveBeenCalledTimes(2);
		expect(worker.postMessage).toHaveBeenCalledTimes(1);
	});

	it("separates themes, languages and diff mappings, and caches skipped results", () => {
		const callback = vi.fn();
		const input = request("x");
		client.prepare(input).subscribe!(callback);
		client.prepare({ ...input, themes: ["github-light", "catppuccin-mocha"] }).subscribe!(callback);
		client.prepare({ ...input, language: "js" }).subscribe!(callback);
		client.prepare({ ...input, blocks: highlightBlocks([{ kind: "add", text: "x" }]) }).subscribe!(callback);
		const worker = workers[0]!;
		expect(worker.postMessage).toHaveBeenCalledTimes(1);
		for (let i = 0; i < 4; i++) worker.onmessage!({});
		expect(client.prepare(input).subscribe).toBeUndefined();
		expect(worker.postMessage).toHaveBeenCalledTimes(4);
		expect(callback).not.toHaveBeenCalled();
	});

	it("limits queued jobs and retains newer work", () => {
		const notify = vi.fn();
		for (let i = 0; i < 100; i++) client.prepare(request(String(i))).subscribe!(notify);
		const worker = workers[0]!;
		for (let i = 0; i < 49; i++) worker.onmessage!({ data: result });
		expect(worker.postMessage).toHaveBeenCalledTimes(49);
		expect(worker.postMessage).toHaveBeenLastCalledWith(request("99"));
	});

	it("evicts heavy entries within the render cache budget", () => {
		const notify = vi.fn();
		const heavy = { tokens: [Array(12000).fill(result.tokens[0]![0])] };
		for (const text of ["a", "b", "c", "a"]) {
			client.prepare(request(text)).subscribe!(notify);
			workers[0]!.onmessage!({ data: heavy });
		}
		expect(workers[0]!.postMessage).toHaveBeenCalledTimes(4);
	});

	it("ignores late replies after a timeout or worker failure and can restart", () => {
		vi.useFakeTimers();
		const notify = vi.fn();
		client.prepare(request("x")).subscribe!(notify);
		client.prepare(request("y")).subscribe!(notify);
		vi.advanceTimersByTime(15000);
		expect(workers[0]!.terminate).toHaveBeenCalledOnce();
		expect(workers[1]!.postMessage).toHaveBeenCalledWith(request("y"));
		workers[0]!.onmessage!({ data: result });
		workers[1]!.onerror!();
		expect(notify).not.toHaveBeenCalled();
		client.prepare(request("z")).subscribe!(notify);
		workers[2]!.onmessage!({ data: result });
		expect(notify).toHaveBeenCalledOnce();
	});

	it("reuses warm tokens immediately in Markdown and code previews without showing plain text first", () => {
		const options = { language: "ts", themes: getShikiThemes(), code: "x" };
		const notify = vi.fn();
		settledCode.highlight(options, notify);
		workers[0]!.onmessage!({ data: result });
		expect(settledCode.highlight(options, notify)).toBe(result);
		const html = renderToStaticMarkup(createElement(HighlightedCode, { code: "x", language: "ts" }));
		expect(html).toContain('class="argon-code-token"');
		expect(notify).toHaveBeenCalledOnce();
		expect(workers[0]!.postMessage).toHaveBeenCalledOnce();
	});

	it("keeps incomplete, unsupported and oversized Markdown plain without launching Shiki", () => {
		const prepare = vi.spyOn(highlighter, "prepare");
		const options = { language: "ts", themes: settledCode.getThemes(), code: "a\nb" };
		const notify = vi.fn();
		expect(settledCode.highlight({ ...options, isIncomplete: true }, notify)?.tokens).toEqual([
			[{ content: "a" }],
			[{ content: "b" }],
		]);
		settledCode.highlight({ ...options, language: "unknown" }, notify);
		settledCode.highlight({ ...options, code: "x".repeat(5000) }, notify);
		expect(prepare).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
	});
});
