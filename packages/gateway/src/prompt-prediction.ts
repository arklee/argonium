import { type PredictionReason, predictionReply, type SessionState } from "@argonium/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Api, AssistantMessage, Model, MutableModels, ThinkingLevel } from "@earendil-works/pi-ai";
import { type Conversation, defineDoc } from "@earendil-works/pi-durable";
import type { DurableView } from "./project.ts";

const instruction = `Predict what the user is most likely to type next, in their own language and style.
Output only one short, natural user message. Do not answer it, call tools, quote it or add a label.
Do not invent facts, give consent, or suggest destructive or sensitive actions.
Prefer a concrete follow-up about an unresolved issue or a question just asked.
If no next message is clear, output NONE.`;

type Prediction = { text: string } | { reason: PredictionReason };

export function predictionResult(reply: AssistantMessage): Prediction {
	if (reply.stopReason === "length") return { reason: "truncated" };
	if (reply.stopReason === "error" || reply.stopReason === "aborted") return { reason: "failed" };
	if (reply.stopReason !== "stop" || reply.content.some((block) => block.type === "toolCall"))
		return { reason: "filtered" };
	const text = reply.content
		.map((block) => (block.type === "text" ? block.text : ""))
		.join("")
		.trim();
	if (/^(?:none[.!]?|null)$/i.test(text)) return { reason: "none" };
	if (!text || text.length > 160 || /[\r\n\u2028\u2029]|^[/`<>{[]/.test(text)) return { reason: "filtered" };
	return { text };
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
	sample: (conversation: Conversation) => Promise<Prediction>;
	result?: Promise<Prediction>;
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
					async sample(conversation): Promise<Prediction> {
						if (models.getProvider(model.provider) !== provider) return { reason: "unavailable" };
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
						)
							.result()
							.catch((error) => {
								if (!signal.aborted) throw error;
							});
						if (!answer) return { reason: "timeout" };
						const timedOut = signal.aborted;
						await recordSample(conversation, answer);
						return timedOut ? { reason: "timeout" } : predictionResult(answer);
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
		): Promise<Prediction> {
			const last = predictionReply(session.state);
			const key = (session.view.docs["pi.provider"] as { sessionId?: string } | undefined)?.sessionId;
			const candidate = key && recent.get(key);
			if (!last || last.id !== replyId || signal.aborted) return { reason: "unavailable" };
			if (!candidate || candidate.timestamp !== last.timestamp) {
				if (last.usage && !last.usage.cacheRead && !last.usage.cacheWrite) return { reason: "noCache" };
				return { reason: "unavailable" };
			}
			const { conversation } = session;
			candidate.waiters++;
			const leave = () => {
				if (--candidate.waiters === 0) candidate.controller.abort();
			};
			signal.addEventListener("abort", leave, { once: true });
			try {
				candidate.result ??= candidate.sample(conversation).catch(() => ({ reason: "failed" as const }));
				const result = await candidate.result;
				if (
					!signal.aborted &&
					!candidate.controller.signal.aborted &&
					session.conversation === conversation &&
					predictionReply(session.state)?.id === replyId
				)
					return result;
				return { reason: "unavailable" };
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
