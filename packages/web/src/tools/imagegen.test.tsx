import type { ToolCallState } from "@argonium/shared";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isPinnedCall, ToolCallCard } from "@/components/ToolCallCard";
import { Activation } from "@/gui/runtime/lifecycle";
import { TranscriptSessionContext } from "@/lib/transcript/session-context";
import { artifactFor, rendererFor, viewFor } from "./registry";
import { registerMediaRenderers } from "./renderers";

vi.mock("react-i18next", async (importOriginal) => ({
	...(await importOriginal<typeof import("react-i18next")>()),
	useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/stores/app", () => ({
	useApp: (selector: (state: unknown) => unknown) => selector({ activeSessionId: "foreground" }),
}));
vi.mock("@/components/Images", () => ({
	SessionImages: ({ sessionId, toolCallId }: { sessionId: string; toolCallId: string }) => (
		<div data-image-preview={toolCallId} data-session={sessionId} />
	),
}));
vi.mock("@/components/Markdown", () => ({ Markdown: ({ text }: { text: string }) => <div>{text}</div> }));

const call = {
	toolCallId: "image-call",
	name: "codex_imagegen",
	source: "builtin",
	args: { prompt: "A landscape", path: "landscape.png" },
	display: { kind: "generic" as const, title: "codex_imagegen" },
};
const done: ToolCallState = { ...call, status: "done", imageCount: 1, output: "Saved image: landscape.png" };

function render(content: ReactNode) {
	return renderToStaticMarkup(
		<TranscriptSessionContext.Provider value="rendered">{content}</TranscriptSessionContext.Provider>,
	);
}

let media: Activation;
beforeEach(() => {
	media = new Activation("builtin:media", "bundled", 0);
	registerMediaRenderers(media);
	media.commit();
	return () => media.dispose();
});

describe("generated image pinned card", () => {
	it.each([false, true])("shows the preview without expanding details (extension view: %s)", (extension) => {
		const tool: ToolCallState = {
			...done,
			...(extension ? { extensionView: { result: ["Saved image: landscape.png"] } } : {}),
		};
		expect(isPinnedCall(call)).toBe(true);
		const html = render(<ToolCallCard call={call} tool={tool} pinned />);
		expect(html).toContain('data-image-preview="image-call" data-session="rendered"');
		expect(renderToStaticMarkup(<ToolCallCard call={call} tool={tool} pinned />)).not.toContain("data-image-preview");
	});

	it.each(["running", "error"] as const)("does not show a successful preview while %s", (status) => {
		const tool: ToolCallState = { ...call, status, imageCount: 0 };
		const html = render(<ToolCallCard call={call} tool={tool} pinned />);
		expect(html).not.toContain("data-image-preview");
	});

	it.each(["npm:other", undefined])("keeps a readable generic body for source %s", (source) => {
		const ref = { ...call, source };
		const tool = { ...done, source };
		expect(isPinnedCall(ref)).toBe(false);
		expect(artifactFor(ref, tool)).toBeUndefined();
		const view = viewFor(ref, tool);
		const { Body } = rendererFor(view);
		const html = render(<Body view={view} />);
		expect(html).toContain(done.output);
		expect(html).toContain('data-image-preview="image-call" data-session="rendered"');
		expect(artifactFor(call, { ...done, source: "npm:other" })).toBeUndefined();
	});

	it("keeps the result text when image metadata is missing from history", () => {
		const view = viewFor(call, { ...done, imageCount: undefined });
		const { Body } = rendererFor(view);
		expect(render(<Body view={view} />)).toContain(done.output);
	});

	it("publishes on commit, keeps row placement stable and revokes only its own presentations", () => {
		expect(artifactFor(call, done)).toBeDefined();
		media.dispose();
		expect(isPinnedCall(call)).toBe(true);
		const next = new Activation("builtin:media", "bundled", 1);
		registerMediaRenderers(next);
		expect(artifactFor(call, done)).toBeUndefined();
		next.commit();
		media.dispose();
		expect(artifactFor(call, done)).toBeDefined();
		next.dispose();
		expect(artifactFor(call, done)).toBeUndefined();
	});
});

it.each(["web_search", "web_run", "url_context"])("shows nested %s sources only for the built-in tool", (name) => {
	const ref = { ...call, name, toolCallId: "parent/2", args: { query: "docs" } };
	const tool: ToolCallState = {
		...ref,
		status: "done",
		parentToolCallId: "parent",
		output: "[Docs](https://example.org/)",
	};
	const view = viewFor(ref, tool);
	const { Body, Trailing } = rendererFor(view);
	expect(isPinnedCall(ref)).toBe(true);
	expect(render(Trailing && <Trailing view={view} />)).toContain("tools.webSearch.sources");
	expect(render(<Body view={view} />)).toContain('href="https://example.org/"');
	for (const source of ["git:other", undefined]) {
		const other = { ...ref, source };
		expect(isPinnedCall(other)).toBe(false);
		expect(rendererFor(viewFor(other, { ...tool, source })).Trailing).toBeUndefined();
	}
	media.dispose();
	expect(rendererFor(view).Trailing).toBeUndefined();
});

it.each(["builtin", undefined])("shows incomplete arguments for source %s", (source) => {
	for (const args of [undefined, {}]) {
		const view = viewFor({ ...call, args, argsText: '{"prompt":"sunrise', source });
		const { Body } = rendererFor(view);
		expect(render(<Body view={view} />)).toContain("sunrise");
	}
});
