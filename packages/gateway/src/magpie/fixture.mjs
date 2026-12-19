// An OpenCode plugin for the real Bun host. Never make vendor requests in the gateway tests.
function events(frames) {
	return new Response(
		frames.map((f) => `${f.type ? `event: ${f.type}\n` : ""}data: ${JSON.stringify(f)}\n\n`).join(""),
		{
			headers: { "content-type": "text/event-stream" },
		},
	);
}

export default async function fixture() {
	if (process.env.ARGONIUM_TOKEN) throw new Error("Gateway credentials reached the plugin");
	return {
		config(config) {
			config.provider.fixture = {
				name: "Fixture",
				npm: "@ai-sdk/openai-compatible",
				api: "https://fixture.invalid/v1",
				models: {
					chat: { id: "wire-id", name: "Chat", limit: { context: 8192, output: 1024 } },
					second: { id: "wire-id" },
					messages: { provider: { npm: "@ai-sdk/anthropic" } },
					responses: { provider: { npm: "@ai-sdk/openai" } },
					gemini: { id: "gemini-wire", provider: { npm: "@ai-sdk/google" } },
				},
			};
		},
		provider: {
			id: "fixture",
			models({ models }, { auth }) {
				if (auth?.key === "second-key") return { second: models.second };
				delete models.second;
				return models;
			},
		},
		auth: {
			provider: "fixture",
			icon: "https://fixture.invalid/icon.png",
			methods: [
				{ type: "api", label: "Key" },
				{
					type: "oauth",
					label: "Browser",
					prompts: [{ type: "text", key: "site", message: "Site", validate: (s) => (s === "ok" ? null : "Try again") }],
					authorize: () => ({
						url: "https://fixture.invalid/login",
						method: "code",
						callback: (code) =>
							code === "test"
								? { type: "success", access: "access-test", refresh: "refresh-test", expires: Date.now() + 3_600_000 }
								: { type: "failed" },
					}),
				},
			],
			async usage(getAuth) {
				return { plan: (await getAuth()).key === "second-key" ? "second" : "first", windows: [] };
			},
			async checkin() {
				return { outcome: "action_required", message: "Finish on the vendor page" };
			},
			async loader(getAuth) {
				const auth = await getAuth();
				const apiKey = auth.key || auth.access;
				return {
					apiKey,
					baseURL: "https://account.invalid/v1",
					async fetch(url, { headers, body, signal }) {
						const req = JSON.parse(body);
						const auth = headers.get("authorization") || headers.get("x-api-key") || headers.get("x-goog-api-key");
						if (!auth?.includes(apiKey)) throw new Error("Wrong credential");
						const route = url.split("?")[0];
						if (route === "https://account.invalid/v1/messages" && req.model === "messages") {
							return events([
								{ type: "message_start", message: { model: "messages", id: "m", usage: {} } },
								{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
								{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "messages" } },
								{ type: "content_block_stop", index: 0 },
								{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
								{ type: "message_stop" },
							]);
						}
						if (route === "https://account.invalid/v1/responses" && req.model === "responses") {
							const item = {
								type: "message",
								id: "msg_1",
								role: "assistant",
								content: [{ type: "output_text", text: "responses" }],
							};
							return events([
								{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
								{ type: "response.output_text.delta", output_index: 0, delta: "responses" },
								{ type: "response.output_item.done", output_index: 0, item },
								{ type: "response.completed", response: { id: "r", status: "completed", output: [item] } },
							]);
						}
						if (route === "https://account.invalid/v1/models/gemini-wire:streamGenerateContent") {
							return events([{ candidates: [{ content: { parts: [{ text: "gemini" }] }, finishReason: "STOP" }] }]);
						}
						if (req.model !== "wire-id" || url !== "https://account.invalid/v1/chat/completions") {
							return new Response(JSON.stringify({ error: { message: `Route: ${url}` } }), { status: 400 });
						}
						const input = req.messages.at(-1).content;
						if (input === "crash") process.exit(1);
						if (input === "wait") {
							return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
						}
						const tool = input === "tool";
						const delta = tool
							? {
									tool_calls: [
										{ index: 0, id: "call1", type: "function", function: { name: "read", arguments: "{}" } },
									],
								}
							: { content: input === "long" ? "a".repeat(300_000) : apiKey === "second-key" ? "second" : "first" };
						const frames = [
							{ choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
							{ choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] },
						];
						return new Response(`${frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")}data: [DONE]\n\n`, {
							headers: { "content-type": "text/event-stream" },
						});
					},
				};
			},
		},
	};
}
