import { createEmptySessionState, type EnvironmentInfo, type TranscriptItem } from "@argonium/shared";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { transcriptActions } from "@/lib/transcript/actions";
import { clearTranscriptCache, transcriptCache } from "@/lib/transcript/cache";
import { setItemOpen } from "@/lib/transcript/disclosure";
import { useApp } from "@/stores/app";
import { useTreeView } from "@/stores/tree-view";
import { ReadonlyTranscript, Transcript } from "./Transcript";

// Render every projected row. Zustand's server snapshot otherwise ignores updates to the test session.
vi.mock("virtua", () => ({
	Virtualizer: ({
		data,
		children,
	}: {
		data: { length: number };
		children: (item: unknown, index: number) => ReactNode;
	}) => Array.from(data, children),
}));
vi.mock("@/stores/app", async (importOriginal) => {
	const app = await importOriginal<typeof import("@/stores/app")>();
	const select = (selector: (state: ReturnType<typeof app.useApp.getState>) => unknown) =>
		selector(app.useApp.getState());
	return { ...app, useApp: Object.assign(select, app.useApp) };
});
vi.mock("react-i18next", async (importOriginal) => ({
	...(await importOriginal<typeof import("react-i18next")>()),
	useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/lib/theme", () => ({ useShikiThemes: () => ["github-light", "github-dark"] }));
vi.mock("@/components/Images", () => ({
	SessionImages: ({ sessionId }: { sessionId: string }) => <div data-image-session={sessionId} />,
}));
vi.mock("@/components/Attachments", () => ({
	FileTag: ({ relativeTo, openTarget }: { relativeTo: string; openTarget: string }) => (
		<button type="button" data-attachment-base={relativeTo}>
			{openTarget}
		</button>
	),
}));
vi.mock("@/components/FileLink", () => ({
	MarkdownFileLink: ({ cwd, target }: { cwd: string; target: string }) => (
		<button type="button" data-file-base={cwd}>
			{target}
		</button>
	),
}));

const connection = {
	status: "connected" as const,
	capabilities: ["sessions.tree", "sessions.continue"],
	environment: { id: "local" } as EnvironmentInfo,
};
const user = { kind: "user" as const, id: "u", text: "Question", imageCount: 1, timestamp: 1 };
const assistant: TranscriptItem = {
	kind: "assistant",
	id: "a",
	blocks: [{ type: "text", text: "See [source](private.ts)" }],
	streaming: false,
	stopReason: "aborted",
	timestamp: 2,
};
const parent = { ...createEmptySessionState({ sessionId: "parent", cwd: "/repo" }), items: [user, assistant] };
const child = {
	...parent,
	cwd: "/child",
	sessionId: "child",
	readOnly: true,
	items: [{ ...user, text: "@child.ts\n\nQuestion" }, assistant],
};

beforeEach(() => {
	useApp.setState({ connection, activeSessionId: "parent", sessionStates: { parent, child } });
});
afterEach(() => {
	clearTranscriptCache();
	useApp.setState(useApp.getInitialState(), true);
	useTreeView.setState(useTreeView.getInitialState(), true);
});

const nativeActions = ["chat.fork", "chat.editAndResend", "chat.regenerate", "chat.continue"];
it("folds work and steps independently after the answer, without hiding the answer or reviving old tasks", () => {
	const tools = {
		task: {
			name: "update_plan",
			toolCallId: "task",
			args: {},
			status: "done" as const,
			todo: { items: [{ step: "optional check", status: "skipped" as const }] },
		},
		read: { name: "read", toolCallId: "read", args: {}, status: "done" as const },
	};
	const items: TranscriptItem[] = [
		user,
		{
			...assistant,
			stopReason: "toolUse",
			blocks: [
				{ type: "text", text: "intermediate update" },
				{ type: "toolCall", name: "update_plan", toolCallId: "task", args: {} },
				{ type: "toolCall", name: "read", toolCallId: "read", args: {} },
			],
		},
		{ ...assistant, id: "b", stopReason: "stop", completedAt: 25001, blocks: [{ type: "text", text: "final answer" }] },
	];
	const render = (status: "running" | "idle" = "idle") =>
		renderToStaticMarkup(<Transcript session={{ ...parent, tools, items, status }} />);
	const live = render("running");
	expect(live).toContain("optional check");
	expect(live).not.toContain('data-kind="summary"');
	for (const work of [false, true]) {
		for (const tasks of [false, true]) {
			setItemOpen("parent", "work:a", work);
			setItemOpen("parent", "tasks:a", tasks);
			const html = render();
			expect(html).toContain("todo.worked");
			expect(html).toContain("todo.skipCount");
			expect(html).not.toContain("todo.steps");
			expect(html).toContain("final answer");
			expect(html.includes("intermediate update")).toBe(work);
			expect(html.includes('data-kind="group"')).toBe(work);
			expect(html.includes("optional check")).toBe(tasks);
			if (work && tasks) expect(html.indexOf("optional check")).toBeLessThan(html.indexOf("intermediate update"));
		}
	}
});
it("marks each question once, with the latest current, only in multi-turn main views", () => {
	const items = [user, assistant, { ...user, id: "u2", text: "@src/file.ts\n\nFollow up" }];
	const session = { ...parent, items };
	const html = renderToStaticMarkup(
		<TooltipProvider>
			<Transcript session={session} />
		</TooltipProvider>,
	);
	const rail = html.match(/<nav[^>]*aria-label="chat.turnNavigation"[^>]*>(.*?)<\/nav>/s)?.[1];
	expect(rail?.match(/chat.turnPosition/g)).toHaveLength(2);
	expect(rail).toContain("chat.turnPosition · Question");
	expect(rail).toContain('chat.turnPosition · Follow up" aria-current="location"');
	expect(rail?.match(/aria-current/g)).toHaveLength(1);
	expect(renderToStaticMarkup(<Transcript session={session} compact />)).not.toContain("chat.turnNavigation");
	expect(renderToStaticMarkup(<Transcript session={parent} />)).not.toContain("chat.turnNavigation");
});

it("uses native rows for controlled text without inheriting files, images, optimistic messages, or actions", () => {
	useApp.setState({ sendingPrompt: { sessionId: "parent", userCount: 1, text: "In flight" } });
	const items = [{ ...user, text: "@private.ts\n\nQuestion" }, assistant];
	const html = renderToStaticMarkup(<ReadonlyTranscript id="parent" items={items} running={false} />);
	expect(html).toContain("@private.ts");
	expect(html).toContain('<span title="private.ts">source</span>');
	expect(html).toContain('data-kind="footer"');
	expect(html).toContain("common.copy");
	for (const token of [...nativeActions, "data-file-base", "data-image-session", "In flight"])
		expect(html).not.toContain(token);
	const live = renderToStaticMarkup(
		<ReadonlyTranscript id="parent" items={[user, { ...assistant, streaming: true, stopReason: undefined }]} running />,
	);
	expect(live).toContain('data-kind="status"');
	expect(live).not.toContain('data-kind="footer"');
});
it("limits native controls to the active writable session and resolves child images and file links against the child", () => {
	const main = renderToStaticMarkup(<Transcript session={parent} />);
	for (const token of nativeActions) expect(main).toContain(token);
	expect(main).not.toContain("chat.locateInTree");
	expect(main).toContain('data-image-session="parent"');
	const nested = renderToStaticMarkup(<Transcript session={child} compact />);
	for (const token of nativeActions) expect(nested).not.toContain(token);
	expect(nested).toContain('data-image-session="child"');
	expect(nested).toContain('data-attachment-base="/child"');
	expect(nested).toContain('data-file-base="/child"');
});
it("keeps quoted paths as code and opens explicit Markdown links in the source workspace", () => {
	const text = "See `packages/gateway/src/engine.ts` and [app.ts](src/app.ts#L42).";
	const items: TranscriptItem[] = [user, { ...assistant, blocks: [{ type: "text", text }] }];
	const html = renderToStaticMarkup(<Transcript session={{ ...child, items }} compact />);
	expect(html).toContain("packages/gateway/src/engine.ts</code>");
	expect(html).toContain('data-file-base="/child">src/app.ts#L42</button>');
});

it("previews reply images in tables only with a native session and a supporting gateway", () => {
	const text = "| Light | Dark |\n| --- | --- |\n| ![Light](icons/a%201.png) | ![Dark](file:///child/b.png) |";
	const items: TranscriptItem[] = [user, { ...assistant, blocks: [{ type: "text", text }] }];
	const render = () => renderToStaticMarkup(<Transcript session={{ ...child, items }} compact />);
	const legacy = render();
	expect(legacy).toContain('data-file-base="/child">icons/a%201.png</button>');
	expect(legacy).toContain('data-file-base="/child">file:///child/b.png</button>');
	useApp.setState({ connection: { ...connection, capabilities: ["fs.inlineImage"] } });
	const html = render();
	expect(html).toContain('aria-label="Light"');
	expect(html).toContain('aria-label="Dark"');
	expect(html).not.toContain("argon-file.invalid");
	expect(html).not.toContain('src="icons/');
	const external = renderToStaticMarkup(<ReadonlyTranscript id="child" items={items} running={false} />);
	expect(external).not.toContain('aria-label="Light"');
	expect(external).not.toContain("data-file-base");
});

it("isolates controlled measurement caches from other views", () => {
	const first = transcriptCache();
	expect(transcriptCache()).not.toBe(first);
	expect(transcriptCache("parent")).not.toBe(first);
	expect(transcriptCache("parent")).toBe(transcriptCache("parent"));
});
it("rechecks a bound action after session or connection changes", async () => {
	const editMessage = vi.fn(async () => {});
	const forkMessage = vi.fn(async () => {});
	const continueTurn = vi.fn(async () => {});
	const switchBranch = vi.fn(async () => {});
	useApp.setState({ editMessage, forkMessage, continueTurn, switchBranch });
	const initial = useApp.getState();
	const actions = transcriptActions("parent", connection)!;
	const invoke = async () => {
		actions.fork("u");
		actions.resume?.();
		actions.switchBranch("u", 1);
		return actions.edit("u", "changed");
	};
	for (const change of [
		{ activeSessionId: "child" },
		{ connection: { ...connection } },
		{ syncingSessions: { parent: true as const } },
		{ unloadedSessions: { parent: true as const } },
		{ sessionStates: { parent: { ...parent, readOnly: true } } },
	]) {
		useApp.setState(change);
		expect(await invoke()).toBe(false);
		useApp.setState(initial, true);
	}
	expect(await invoke()).toBe(true);
	for (const fn of [forkMessage, continueTurn, switchBranch, editMessage]) expect(fn).toHaveBeenCalledTimes(1);
	expect(forkMessage).toHaveBeenCalledWith("parent", "u");
	expect(transcriptActions("parent", undefined)).toBeUndefined();
	expect(transcriptActions("parent", { ...connection, capabilities: [] })).toMatchObject({
		resume: undefined,
	});
});

it("renders compact tool summaries as inline disclosures in main, subagent and embedded chats", () => {
	const items: TranscriptItem[] = [
		user,
		{ ...assistant, blocks: [{ type: "toolCall", name: "bash", toolCallId: "cmd", args: { command: "ls" } }] },
	];
	for (const view of [
		<Transcript key="main" session={{ ...parent, items }} />,
		<Transcript key="child" session={{ ...child, items }} compact />,
		<ReadonlyTranscript key="embedded" id="x" items={items} running={false} />,
	]) {
		const html = renderToStaticMarkup(view);
		const summary = html.split("<button").find((part) => part.includes("tools.calls"));
		expect(summary).toContain('aria-expanded="false"');
		expect(html).not.toContain("data-operation=");
	}
});
