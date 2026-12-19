import { createHash, randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { copyJson, type JsonRepresentation } from "@earendil-works/chord/json";
import type { Api, Message, Model, Models, MutableModels, Usage } from "@earendil-works/pi-ai";
import {
	AgentDoc,
	CompactionTask,
	defineDocFamily,
	defineExtension,
	type GenerationHooks,
	GenerationTask,
	type Harness,
	type HookApi,
	hook,
	type JsonObject,
	ProviderDoc,
	type Tx,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { log } from "./config.ts";
import { compressedImages, expand, leadingPrompt, protocol, type Replay, remoteCompact } from "./responses-compact.ts";

// Durable's summary hook only accepts text. Put a reference there, never ciphertext:
// the transcript, search, token estimator and unrelated providers all see the text.
type Checkpoint = {
	provider: string;
	model: string;
	issuer: string;
	history: JsonObject[];
	plaintext?: string;
};
const Checkpoints = defineDocFamily<Checkpoint, Checkpoint>({
	kind: "argonium.responses-checkpoint",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	family: true,
	initial: (checkpoint) => checkpoint,
	checkpointWhen: () => true,
});

const notice = "Older history is stored in a remote checkpoint. If unavailable, rely only on recent messages.";

function reference(message?: Message) {
	if (message?.role !== "user" || !Array.isArray(message.content) || message.content.length !== 1) return;
	const part = message.content[0];
	if (part?.type !== "text") return;
	const id =
		part.text.includes(notice) && /\[responses-checkpoint:([0-9a-f-]{36})\]\n<\/summary>$/.exec(part.text)?.[1];
	if (id) return { id, marker: part.text };
}

// Instance IDs distinguish two logins of the same provider. Also guard against an
// edited endpoint or a different account signed back in under the same instance.
async function issuer(models: Models, model: Model<Api>, signal?: AbortSignal) {
	const resolved = await models.getAuth(model, { signal });
	if (!resolved) throw new Error("Cannot identify compaction provider");
	const { apiKey, baseUrl, headers } = resolved.auth;
	let account = apiKey;
	if (apiKey?.split(".").length === 3) {
		try {
			const claims = JSON.parse(Buffer.from(apiKey.split(".")[1]!, "base64url").toString());
			account = claims["https://api.openai.com/auth"]?.chatgpt_account_id ?? apiKey;
		} catch {
			// Not a ChatGPT token.
		}
	}
	const scope = [model.provider, model.api, baseUrl ?? model.baseUrl, account, headers, model.headers];
	return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

async function charge(tx: Tx, api: HookApi, model: Model<Api>, usage: Usage) {
	const totals = (await tx.doc(UsageDoc, api.conversationId)).models;
	const key = `${model.provider}/${model.id}`;
	const total = totals[key];
	if (!total) {
		totals[key] = copyJson(usage, { omitUndefinedProperties: true }) as JsonRepresentation<Usage>;
		return;
	}
	for (const field of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const)
		total[field] += usage[field];
	for (const field of ["input", "output", "cacheRead", "cacheWrite", "total"] as const)
		total.cost[field] += usage.cost[field];
	if (usage.reasoning) total.reasoning = (total.reasoning ?? 0) + usage.reasoning;
}

const summarize =
	"Produce a concise handoff summary of the preceding context. Preserve goals, constraints, decisions, progress, pending work and exact paths. Do not continue the task or call tools.";

function deadline(ctx: Context) {
	const timeout = AbortSignal.timeout(300_000);
	return ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, timeout]) : timeout;
}

type WorkSample = {
	route: string;
	baseline: number;
	reply: number;
	responseId?: string;
	prompt?: string;
	images: boolean;
};

// Observe the actual work request, not compaction, speculation or recovery calls.
// Never retain the full payload: it can include tools, images and encrypted history.
function observeCodex(models: MutableModels) {
	const recent = new Map<string, WorkSample>();
	const stream = models.streamSimple.bind(models);
	models.streamSimple = (model, request, options) => {
		const session = options?.sessionId;
		const first = request.messages[0];
		if (
			!session ||
			options.cacheRetention === "none" ||
			!options.onPayload ||
			protocol(model) !== "remote-v2" ||
			first?.role !== "system"
		)
			return stream(model, request, options);
		let prompt: string | undefined;
		let scope: Promise<string | undefined> | undefined;
		let images = false;
		const events = stream(model, request, {
			...options,
			async onPayload(payload, selected) {
				const wire = (await options.onPayload?.(payload, selected)) ?? payload;
				const head = leadingPrompt(wire, request.messages);
				prompt = head && head.text.length <= 256_000 ? head.text : undefined;
				// Fingerprinting must not delay or fail the work request.
				scope = issuer(models, model, options.signal).catch(() => undefined);
				return wire;
			},
			onProviderStreamEvent(event, selected) {
				if (
					!options.fetch &&
					selected.provider === "openai-codex" &&
					selected.baseUrl === "https://chatgpt.com/backend-api"
				)
					images = compressedImages(event) ?? images;
				return options.onProviderStreamEvent?.(event, selected);
			},
		});
		void events
			.result()
			.then(async (reply) => {
				const identity = await scope;
				if (!identity || options.signal?.aborted || !["stop", "length", "toolUse"].includes(reply.stopReason)) return;
				recent.delete(session);
				if (recent.size >= 32) recent.delete(recent.keys().next().value!);
				recent.set(session, {
					route: `${identity}/${model.id}`,
					baseline: first.timestamp,
					reply: reply.timestamp,
					responseId: reply.responseId,
					prompt,
					images,
				});
			})
			.catch(() => undefined);
		return events;
	};
	return recent;
}

export function codexCompact(
	getHarness: () => Harness,
	prepareRequest: GenerationHooks["beforeRequest"],
	models: MutableModels,
) {
	const recent = observeCodex(models);
	const paused = new Map<string, number>();
	// Both generation hooks receive the same request-phase runtime, also on provider retries.
	const pending = new WeakMap<HookApi, Replay & { issuer: string }>();

	async function workPrefix(
		api: HookApi,
		ctx: Context,
		model: Model<Api>,
		route: string,
		sessionId: string | undefined,
		prefix: Message[],
	) {
		const sample = sessionId && recent.get(sessionId);
		if (!sample || sample.route !== route || prefix[0]?.role !== "system" || sample.baseline !== prefix[0].timestamp)
			return;
		// A reset can keep the session ID. Check that the successful reply is still
		// on this branch, even if Durable is retaining that turn outside the cut.
		const matches = (m: Message) =>
			m.role === "assistant" &&
			m.timestamp === sample.reply &&
			m.responseId === sample.responseId &&
			m.provider === model.provider &&
			m.model === model.id;
		if (!prefix.some(matches)) {
			const conversation = await getHarness().conversation(api.conversationId, ctx);
			if (!(await conversation?.context(ctx))?.messages.some(matches)) return;
		}
		return {
			prompt: sample.prompt,
			socket: sample.images && prefix.some((m) => m.role === "toolResult" && m.content.some((p) => p.type === "image")),
		};
	}

	async function textSummary(
		api: HookApi,
		ctx: Context,
		model: Model<Api>,
		messages: Message[],
		prior?: Replay,
		instructions?: string,
	) {
		const signal = deadline(ctx);
		const timestamp = api.now();
		const content = instructions ? `${summarize}\nAdditional focus: ${instructions}` : summarize;
		const reply = await api.models.completeSimple(
			model,
			{
				messages: [...messages.filter((m) => m.role !== "system"), { role: "user", content, timestamp }],
			},
			{
				signal,
				transport: "sse",
				cacheRetention: "none",
				maxTokens: 8192,
				onPayload: prior ? (payload) => expand(payload, prior) : undefined,
			},
		);
		signal.throwIfAborted();
		await getHarness().commit((tx) => charge(tx, api, model, reply.usage), ctx);
		const text = reply.content
			.flatMap((c) => (c.type === "text" ? [c.text] : []))
			.join("\n")
			.trim();
		if (!text || reply.stopReason !== "stop" || reply.content.some((c) => c.type === "toolCall")) return;
		return text;
	}

	// Ask only the issuer to interpret an opaque checkpoint. On a model switch, only
	// the checkpoint is sent back, never the new prompt or messages on the new provider.
	async function transfer(api: HookApi, ctx: Context, checkpoint: Checkpoint, ref: { id: string; marker: string }) {
		if (checkpoint.plaintext) return checkpoint.plaintext;
		const model = api.models.getModel(checkpoint.provider, checkpoint.model);
		if (!model || (await issuer(api.models, model, ctx.abortSignal)) !== checkpoint.issuer) return;
		const text = await textSummary(api, ctx, model, [{ role: "user", content: ref.marker, timestamp: api.now() }], {
			marker: ref.marker,
			history: checkpoint.history,
		});
		if (!text) return;
		await getHarness().commit(async (tx) => {
			(await tx.doc(Checkpoints, api.conversationId, ref.id, checkpoint)).plaintext = text;
		}, ctx);
		return text;
	}

	return defineExtension({
		name: "argonium-codex-compact",
		hooks: [
			hook(CompactionTask, {
				async beforeCompact({ entries, messages, instructions }, api, ctx) {
					const ref = entries[0]?.kind === "pi.compaction" ? reference(messages[0]) : undefined;
					const agent = await api.snapshot(AgentDoc, api.conversationId, ctx);
					const selected = agent?.model;
					const model = selected && api.models.getModel(selected.provider, selected.modelId);
					// The native compact protocols have no equivalent of a manual summary focus.
					if (!model || (!ref && (!protocol(model) || instructions))) return;
					const signal = deadline(ctx);
					const prefix = [...messages];
					const previous = ref && (await api.snapshot(Checkpoints, api.conversationId, ref.id, ctx));
					const scope = protocol(model) && (await issuer(api.models, model, signal).catch(() => undefined));
					let prior: Replay | undefined;
					if (ref) {
						if (!previous) return { kind: "decline" };
						if (scope === previous.issuer) prior = { marker: ref.marker, history: previous.history };
						else {
							// Never replace an unreadable checkpoint with a summary of its marker.
							const text = await transfer(api, ctx, previous, ref).catch(() => undefined);
							if (!text) return { kind: "decline" };
							prefix[0] = { role: "user", content: `Earlier conversation summary:\n${text}`, timestamp: api.now() };
						}
					}
					const route = `${scope}/${model.id}`;
					if (scope && !instructions && (paused.get(route) ?? 0) <= api.now()) {
						try {
							// Durable stores the initial system entry after the first input. Only
							// that baseline leads the request; later updates stay where they occurred.
							const baseline = prefix.findIndex((message) => message.role === "system");
							if (baseline > 0) prefix.unshift(...prefix.splice(baseline, 1));
							const prepared = await prepareRequest({ messages: prefix }, api, ctx);
							const sessionId = (await api.snapshot(ProviderDoc, api.conversationId, ctx))?.sessionId;
							const work = await workPrefix(api, ctx, model, route, sessionId, prefix);
							const { history, usage } = await remoteCompact(api.models, model, prepared?.messages ?? prefix, signal, {
								prior,
								sessionId,
								...work,
								onDenied() {
									if (signal.aborted) return;
									paused.delete(route);
									if (paused.size >= 128) paused.delete(paused.keys().next().value!);
									paused.set(route, api.now() + 30 * 60_000);
								},
								thinkingLevel: agent.thinkingLevel,
							});
							const id = randomUUID();
							await getHarness().commit(async (tx) => {
								await tx.doc(Checkpoints, api.conversationId, id, {
									provider: model.provider,
									model: model.id,
									issuer: scope,
									history,
								});
								await charge(tx, api, model, usage);
							}, ctx);
							return {
								kind: "summary",
								summary: `${notice} [responses-checkpoint:${id}]`,
							};
						} catch (error) {
							ctx.abortSignal?.throwIfAborted();
							log(
								"Remote compaction failed; falling back to a text summary.",
								error instanceof Error ? error.message : String(error),
							);
						}
					}
					if (!ref) return;
					const summary = await textSummary(api, ctx, model, prefix, prior, instructions).catch(() => undefined);
					return summary ? { kind: "summary", summary } : { kind: "decline" };
				},
			}),
			hook(GenerationTask, {
				async beforeRequest({ messages }, api, ctx) {
					const first = messages.find((m) => m.role !== "system");
					const ref = reference(first);
					if (!ref) return;
					const conversation = await getHarness().conversation(api.conversationId, ctx);
					const head = (await conversation?.context(ctx))?.head;
					if (head?.kind !== "pi.compaction" || reference(head.model?.[0])?.marker !== ref.marker) return;
					const checkpoint = await api.snapshot(Checkpoints, api.conversationId, ref.id, ctx);
					if (!checkpoint) return;
					const selected = (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
					const model = selected && api.models.getModel(selected.provider, selected.modelId);
					if (
						model &&
						model.provider === checkpoint.provider &&
						protocol(model) &&
						(await issuer(api.models, model, ctx.abortSignal)) === checkpoint.issuer
					) {
						pending.set(api, { marker: ref.marker, history: checkpoint.history, issuer: checkpoint.issuer });
						return;
					}
					const summary = await transfer(api, ctx, checkpoint, ref).catch(() => undefined);
					if (summary)
						return {
							messages: messages.map(
								(m): Message =>
									m === first
										? { role: "user", content: `Earlier conversation summary:\n${summary}`, timestamp: m.timestamp }
										: m,
							),
						};
				},
				async beforeProviderRequest({ model, payload }, api, ctx) {
					const prior = pending.get(api);
					if (prior && protocol(model) && (await issuer(api.models, model, ctx.abortSignal)) === prior.issuer)
						return { payload: expand(payload, prior) };
				},
			}),
		],
	});
}
