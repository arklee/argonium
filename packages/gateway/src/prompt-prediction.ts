import { predictionReply, type SessionState } from "@argonium/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Api, AssistantMessage, Model, MutableModels, ThinkingLevel } from "@earendil-works/pi-ai";
import { type Conversation, defineDoc } from "@earendil-works/pi-durable";
import type { DurableView } from "./project.ts";

const instruction = `Predict what the user is most likely to type next, in their own language and style.
Output only one short, natural user message. Do not answer it, call tools, quote it or add a label.
Do not invent facts, give consent, or suggest destructive or sensitive actions.
If the task is complete or no next message is clear, output NONE.`;

export function predictionText(reply: AssistantMessage) {
	if (reply.stopReason !== "stop" || reply.content.some((block) => block.type === "toolCall")) return;
	const text = reply.content
		.map((block) => (block.type === "text" ? block.text : ""))
		.join("")
		.trim();
	if (!text || text.length > 160 || /[\r\n\u2028\u2029]|^[/`<>{[]|^(?:none[.!]?|null)$/i.test(text)) return;
	return text;
}

// Count the sample once, separately from the transcript and the active context window.
export const PredictionUsage = defineDoc({
	kind: "argonium.prediction-usage",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } }),
	checkpointWhen: () => true,
});

async function recordSample(conversation: Conversation, { usage }: AssistantMessage) {
	const tokens = usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	if (!tokens) return;
	await conversation.commit(async (tx) => {
		const total = await tx.doc(PredictionUsage, conversation.id);
		total.input += usage.input;
		total.output += usage.output;
		total.cacheRead += usage.cacheRead;
		total.cacheWrite += usage.cacheWrite;
		total.totalTokens += tokens;
		total.cost.total += usage.cost.total;
	}, BACKGROUND_CONTEXT);
}

interface Candidate {
	timestamp: number;
	controller: AbortController;
	expiry: ReturnType<typeof setTimeout>;
	waiters: number;
	sample: (conversation: Conversation) => Promise<string | undefined>;
	result?: Promise<string | undefined>;
}

function predictionEffort(model: Model<Api>, reply: AssistantMessage, level: ThinkingLevel | undefined) {
	if (!level || level === "minimal" || level === "low") return level;
	const { api, compat, thinkingLevelMap } = model;
	if (api !== "openai-responses" && api !== "openai-codex-responses" && api !== "anthropic-messages") return level;
	if (!compat || !("supportsMidConvoEffort" in compat) || !compat.supportsMidConvoEffort) return level;
	// Pi only records the native level on managed turns. Some logins ignore the catalog flag.
	// Without this marker Pi can't replay the original effort before appending the new one.
	if (reply.provider !== model.provider || reply.api !== api || reply.model !== model.id) return level;
	if (reply.providerThinkingLevel !== level) return level;
	if (!model.reasoning || model.samplingParamsByThinkingLevel) return level;
	if (thinkingLevelMap?.low !== undefined && thinkingLevelMap.low !== "low") return level;
	// Omitting reasoning to request "off" can also omit historical effort markers.
	return "low";
}

/** Install inside the tool-description wrapper: these are the actual outgoing messages, after all filters.
 * A Durable fork would mint a different provider session ID. Replay the immutable prefix directly instead. */
export function configurePromptPredictions(models: MutableModels) {
	const stream = models.streamSimple.bind(models);
	const recent = new Map<string, Candidate>();
	function discard(key: string) {
		const candidate = recent.get(key);
		if (!candidate) return;
		recent.delete(key);
		clearTimeout(candidate.expiry);
		candidate.controller.abort();
	}
	models.streamSimple = (model, request, options) => {
		if (!options?.sessionId) return stream(model, request, options);
		const { sessionId, cacheRetention, onPayload, headers, identity, metadata } = options;
		discard(sessionId);
		if (cacheRetention === "none") return stream(model, request, options);
		// Effort can be encoded in the cached prefix. Keep the work request's settings, not its task callbacks.
		const { reasoning, thinkingBudgets, samplingParams, temperature, toolChoice, maxTokens } = options;
		const thinking = reasoning || (model.reasoning && model.thinkingLevelMap?.off === null);
		// Leave room for reasoning. Budget-based Claude adds its thinking budget to this answer allowance.
		const sampleLimit = Math.min(maxTokens ?? model.maxTokens, thinking ? 1024 : 96);
		const provider = models.getProvider(model.provider);
		// A task hook may replace the wire payload (e.g. expand an opaque checkpoint). Don't reuse
		// a finished task's hooks, or send an unexpanded transcript with a different cache prefix.
		let replaced = false;
		const events = stream(model, request, {
			...options,
			onPayload: onPayload
				? async (payload, selected) => {
						const next = await onPayload(payload, selected);
						if (next !== undefined && next !== payload) replaced = true;
						return next;
					}
				: undefined,
		});
		void events
			.result()
			.then((reply) => {
				// Don't speculate on providers that haven't reported any cache activity.
				if (replaced || reply.stopReason !== "stop" || !(reply.usage.cacheRead || reply.usage.cacheWrite)) return;
				const controller = new AbortController();
				discard(sessionId);
				if (recent.size >= 32) discard(recent.keys().next().value!);
				recent.set(sessionId, {
					timestamp: reply.timestamp,
					controller,
					expiry: setTimeout(() => discard(sessionId), 20_000).unref(),
					waiters: 0,
					async sample(conversation) {
						if (models.getProvider(model.provider) !== provider) return;
						const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
						const answer = await stream(
							model,
							{
								...request,
								messages: [...request.messages, reply, { role: "user", content: instruction, timestamp: Date.now() }],
							},
							{
								sessionId,
								cacheRetention,
								headers,
								identity,
								metadata,
								reasoning: predictionEffort(model, reply, reasoning),
								thinkingBudgets,
								samplingParams,
								temperature,
								toolChoice,
								// Never advance the main WebSocket or provider thread. No agent loop to execute tools.
								transport: "sse",
								disableContinuation: true,
								maxTokens: sampleLimit,
								maxRetries: 0,
								signal,
							},
						).result();
						await recordSample(conversation, answer);
						return signal.aborted ? undefined : predictionText(answer);
					},
				});
			})
			.catch(() => undefined);
		return events;
	};

	return {
		async predict(
			session: { state: SessionState; view: DurableView; conversation: Conversation },
			replyId: string,
			signal: AbortSignal,
		) {
			const last = predictionReply(session.state);
			const key = (session.view.docs["pi.provider"] as { sessionId?: string } | undefined)?.sessionId;
			const candidate = key && recent.get(key);
			if (!last || last.id !== replyId || !candidate || candidate.timestamp !== last.timestamp || signal.aborted)
				return;
			const { conversation } = session;
			candidate.waiters++;
			const leave = () => {
				if (--candidate.waiters === 0) candidate.controller.abort();
			};
			signal.addEventListener("abort", leave, { once: true });
			try {
				candidate.result ??= candidate.sample(conversation).catch(() => undefined);
				const text = await candidate.result;
				if (
					!signal.aborted &&
					!candidate.controller.signal.aborted &&
					session.conversation === conversation &&
					predictionReply(session.state)?.id === replyId
				)
					return text;
			} finally {
				signal.removeEventListener("abort", leave);
				if (!signal.aborted) candidate.waiters--;
			}
		},
		close() {
			for (const key of recent.keys()) discard(key);
		},
	};
}
