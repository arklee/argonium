/**
 * One of pi's providers under another id: the piece that lets a provider the user adds be its own thing while the
 * type it was made from (OpenAI, Anthropic, GitHub Copilot…) is only where it came from.
 *
 * pi keys everything on the provider id: routing, the stored credential, sign-in, what counts as "the same model"
 * when earlier replies are replayed. So an instance is registered under its own id, and its models carry it. But
 * pi's request code also behaves differently for certain ids ("openai" signed in with ChatGPT, "github-copilot"),
 * and would not for an id it has never heard of. Hence the translation here, at the one place a request is handed
 * to pi's own provider: the model goes in under the type's id, and what comes back is put under the instance's.
 *
 * Earlier replies are translated the same way, so the instance replays its own (reasoning, item ids) exactly as
 * the type would. Replies of ANOTHER provider that happens to bear the type's id are given a name that matches
 * nothing: without that they would pass for this instance's own, and encrypted reasoning of one account would be
 * sent with another's.
 */

import type { Provider } from "@earendil-works/pi-ai";

export interface InstanceOptions {
	id: string;
	name: string;
	/** Where requests go instead of the type's own address. */
	baseUrl?: string;
	/** Sent with every request. pi sends a model's headers, not a provider's, so they are put on each model. */
	headers?: Record<string, string>;
	/**
	 * Whether a key found in the environment counts when nothing is stored for the instance. Off for instances:
	 * otherwise every OpenAI the user adds would be signed in as soon as OPENAI_API_KEY is set.
	 */
	ambient?: boolean;
}

/** What a reply of another provider is called while this one's request is built: no provider is named this. */
const ELSEWHERE = "~elsewhere";

type Named = { provider?: unknown };
type Listed = { id: string; type?: string; provider?: unknown; baseUrl?: string; headers?: Record<string, string> };

export function asInstance(type: Provider, options: InstanceOptions): Provider {
	const { id, name, baseUrl, headers } = options;
	const same = id === type.id;

	/** A model as the instance lists it. */
	const outward = <M extends Listed>(model: M): M => ({
		...model,
		provider: id,
		...(baseUrl ? { baseUrl } : {}),
		...(headers ? { headers: { ...model.headers, ...headers } } : {}),
	});
	/** A model as the type's own code must see it. Address and headers stay the instance's. */
	const inward = <M extends Named>(model: M): M => (same ? model : { ...model, provider: type.id });
	/** Anything that says which provider it is of: a reply, or an event carrying one. */
	const relabel = <T>(value: T, from: string, to: string): T =>
		value && typeof value === "object" && (value as Named).provider === from ? { ...value, provider: to } : value;
	const contextIn = <C>(context: C): C => {
		const messages = (context as { messages?: unknown[] }).messages;
		if (same || !Array.isArray(messages)) return context;
		return {
			...context,
			messages: messages.map((message) => {
				const provider = (message as Named | null)?.provider;
				if (provider === id) return { ...(message as object), provider: type.id };
				if (provider === type.id) return { ...(message as object), provider: `${type.id}${ELSEWHERE}` };
				return message;
			}),
		};
	};
	/** The events of a reply, each under the instance's id. */
	const eventOut = <E>(event: E): E => {
		if (same || !event || typeof event !== "object") return event;
		const out = { ...(event as Record<string, unknown>) };
		for (const key of ["partial", "message", "error"]) out[key] = relabel(out[key], type.id, id);
		return out as E;
	};
	const streamOut = <S extends object>(stream: S): S => {
		if (same) return stream;
		return new Proxy(stream, {
			get(target, key) {
				if (key === Symbol.asyncIterator)
					return () => {
						const inner = (target as unknown as AsyncIterable<unknown>)[Symbol.asyncIterator]();
						return {
							next: async () => {
								const step = await inner.next();
								return step.done ? step : { done: false, value: eventOut(step.value) };
							},
							return: async (value?: unknown) => (await inner.return?.(value)) ?? { done: true, value: undefined },
						};
					};
				if (key === "result")
					return async () => relabel(await (target as unknown as { result(): Promise<unknown> }).result(), type.id, id);
				const value = Reflect.get(target, key, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	};
	/** The type's own choice among models, made on its view of them, applied to the instance's. */
	const filtered =
		(pick: (models: readonly never[], credential: never) => readonly Listed[]) =>
		(models: readonly Listed[], credential: unknown) => {
			const kept = new Set(
				pick(models.map(inward) as never, credential as never).map((model) => `${model.type ?? ""}\n${model.id}`),
			);
			return models.filter((model) => kept.has(`${model.type ?? ""}\n${model.id}`));
		};

	const apiKey = type.auth.apiKey;
	const auth =
		options.ambient || !apiKey
			? type.auth
			: {
					...type.auth,
					apiKey: {
						...apiKey,
						// Nothing stored for this instance: it is not signed in, whatever the environment holds.
						resolve: async (input: Parameters<typeof apiKey.resolve>[0]) =>
							input.credential ? apiKey.resolve(input) : undefined,
						...(apiKey.check
							? {
									check: async (input: Parameters<NonNullable<typeof apiKey.check>>[0]) =>
										input.credential ? apiKey.check!(input) : undefined,
								}
							: {}),
					},
				};

	const own: Record<string | symbol, unknown> = {
		id,
		name,
		baseUrl: baseUrl ?? type.baseUrl,
		auth,
		getModels: () => type.getModels().map((model) => outward(model as never)),
		...(type.getAllModels ? { getAllModels: () => type.getAllModels!().map((model) => outward(model as never)) } : {}),
		...(type.filterModels ? { filterModels: filtered(type.filterModels.bind(type) as never) } : {}),
		...(type.filterAllModels ? { filterAllModels: filtered(type.filterAllModels.bind(type) as never) } : {}),
		stream: (model: never, context: never, opts: never) =>
			streamOut(type.stream(inward(model), contextIn(context), opts)),
		streamSimple: (model: never, context: never, opts: never) =>
			streamOut(type.streamSimple(inward(model), contextIn(context), opts)),
		...(type.fetchDeferred
			? {
					fetchDeferred: (model: never, handle: never, opts: never) =>
						streamOut(type.fetchDeferred!(inward(model), handle, opts)),
				}
			: {}),
		...(type.cancelDeferred
			? {
					cancelDeferred: (model: never, handle: never, opts: never) =>
						type.cancelDeferred!(inward(model), handle, opts),
				}
			: {}),
		...(type.generateImages
			? {
					generateImages: async (model: never, context: never, opts: never) =>
						relabel(await type.generateImages!(inward(model), context, opts), type.id, id),
				}
			: {}),
		...(type.classify
			? {
					classify: async (model: never, context: never, opts: never) =>
						relabel(await type.classify!(inward(model), context, opts), type.id, id),
				}
			: {}),
	};
	// Whatever else the type has (refreshing its list, say) stays the type's.
	return new Proxy(type, {
		get(target, key) {
			if (key in own) return own[key];
			if (key === "headers") return undefined;
			const value = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
		has: (target, key) => key in own || key in target,
	}) as Provider;
}
