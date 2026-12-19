/**
 * Signing in to model providers from a client.
 *
 * pi-ai drives a login through an `AuthInteraction` (prompt / notify). Here every prompt becomes part of a
 * gateway-owned `AuthFlow` broadcast to all clients, so a login survives a client reconnecting and any client can
 * answer it, like a session's interactions. The credential lands in the gateway's own store (models.ts).
 *
 * OAuth flows that listen for a browser redirect on localhost only complete by themselves when the browser runs on
 * the gateway's machine; from another device the flow's "paste the redirect URL" prompt is the way through.
 */

import { randomUUID } from "node:crypto";
import type { AuthFlow, AuthFlowEvent, AuthPromptInfo, AuthType } from "@argonium/shared";
import type { AuthEvent, AuthInteraction, AuthPrompt, Models } from "@earendil-works/pi-ai";
import { log } from "./config.ts";

const FINISHED_FLOW_TTL_MS = 10 * 60_000;
const MAX_EVENTS = 20;

type LoginInteraction = AuthInteraction;
type PiAuthPrompt = AuthPrompt;
type PiAuthEvent = AuthEvent;

/** For plugin accounts the plugin host saves the credential, not Pi (including for a new account). */
export interface PluginLogin {
	name: string;
	/** A host restart also cancels a prompt that is still waiting on the client. */
	signal: AbortSignal;
	run(interaction: AuthInteraction): Promise<void>;
}

interface FlowEntry {
	flow: AuthFlow;
	controller: AbortController;
	answer?: { promptId: string; resolve: (value: string) => void; reject: (error: Error) => void };
}

export class AuthFlows {
	private readonly flows = new Map<string, FlowEntry>();

	constructor(
		private readonly models: Models,
		private readonly onFlow: (flow: AuthFlow) => void,
		/** A sign-in or sign-out went through: the offered models may have changed. */
		private readonly onChanged: () => Promise<void>,
	) {}

	list(): AuthFlow[] {
		this.prune();
		return [...this.flows.values()].map((entry) => entry.flow);
	}

	start(providerId: string, type: AuthType, plugin?: PluginLogin): string {
		const provider = plugin ?? this.models.getProvider(providerId);
		if (!provider) throw new Error(`Unknown provider: ${providerId}`);
		for (const entry of this.flows.values()) {
			if (entry.flow.providerId === providerId && entry.flow.status === "running") return entry.flow.flowId;
		}
		const entry: FlowEntry = {
			flow: {
				flowId: randomUUID(),
				providerId,
				providerName: provider.name,
				type,
				status: "running",
				events: [],
				startedAt: Date.now(),
			},
			controller: new AbortController(),
		};
		this.flows.set(entry.flow.flowId, entry);
		this.publish(entry);
		void this.run(entry, plugin);
		return entry.flow.flowId;
	}

	respond(flowId: string, promptId: string, value: string): boolean {
		const entry = this.flows.get(flowId);
		if (!entry?.answer || entry.answer.promptId !== promptId) return false;
		const { resolve } = entry.answer;
		entry.answer = undefined;
		entry.flow = { ...entry.flow, prompt: undefined };
		this.publish(entry);
		resolve(value);
		return true;
	}

	cancel(flowId: string): void {
		const entry = this.flows.get(flowId);
		if (entry?.flow.status !== "running") return;
		entry.controller.abort();
		entry.answer?.reject(new Error("Login cancelled"));
		entry.answer = undefined;
	}

	async logout(providerId: string): Promise<void> {
		await this.models.logout(providerId);
		await this.onChanged();
	}

	dispose(): void {
		for (const entry of this.flows.values()) this.cancel(entry.flow.flowId);
	}

	private async run(entry: FlowEntry, plugin?: PluginLogin): Promise<void> {
		const interaction: LoginInteraction = {
			signal: entry.controller.signal,
			prompt: (prompt) => this.ask(entry, prompt),
			notify: (event) => this.addEvent(entry, event),
		};
		const cancel = () => this.cancel(entry.flow.flowId);
		plugin?.signal.addEventListener("abort", cancel, { once: true });
		try {
			if (plugin) await plugin.run(interaction);
			else await this.models.login(entry.flow.providerId, entry.flow.type, interaction, { agentName: "argonium" });
			entry.flow = { ...entry.flow, status: "succeeded", prompt: undefined };
			await this.onChanged();
		} catch (error) {
			const cancelled = entry.controller.signal.aborted;
			const message = error instanceof Error ? error.message : String(error);
			if (!cancelled && !plugin) log(`login to ${entry.flow.providerId} failed: ${message}`);
			entry.flow = {
				...entry.flow,
				status: cancelled ? "cancelled" : "failed",
				prompt: undefined,
				error: cancelled ? undefined : message,
			};
		} finally {
			plugin?.signal.removeEventListener("abort", cancel);
		}
		entry.answer = undefined;
		this.publish(entry);
	}

	private ask(entry: FlowEntry, prompt: PiAuthPrompt): Promise<string> {
		if (entry.controller.signal.aborted) return Promise.reject(new Error("Login cancelled"));
		const info: AuthPromptInfo = {
			id: randomUUID(),
			type: prompt.type,
			message: prompt.message,
			placeholder: "placeholder" in prompt ? prompt.placeholder : undefined,
			options:
				prompt.type === "select"
					? prompt.options.map((o) => ({ id: o.id, label: o.label, description: o.description }))
					: undefined,
		};
		return new Promise<string>((resolve, reject) => {
			entry.answer = { promptId: info.id, resolve, reject };
			entry.flow = { ...entry.flow, prompt: info };
			this.publish(entry);
			// A flow may withdraw a prompt (e.g. a manual-code prompt raced by a browser callback).
			prompt.signal?.addEventListener(
				"abort",
				() => {
					if (entry.answer?.promptId !== info.id) return;
					entry.answer = undefined;
					entry.flow = { ...entry.flow, prompt: undefined };
					this.publish(entry);
					reject(new Error("Prompt withdrawn"));
				},
				{ once: true },
			);
		});
	}

	private addEvent(entry: FlowEntry, event: PiAuthEvent): void {
		let next: AuthFlowEvent;
		switch (event.type) {
			case "info":
				next = {
					type: "info",
					message: event.message,
					links: event.links?.map((l) => ({ url: l.url, label: l.label })),
				};
				break;
			case "auth_url":
				next = { type: "auth_url", url: event.url, instructions: event.instructions };
				break;
			case "device_code":
				next = {
					type: "device_code",
					userCode: event.userCode,
					verificationUri: event.verificationUri,
					expiresInSeconds: event.expiresInSeconds,
				};
				break;
			case "progress":
				next = { type: "progress", message: event.message };
				break;
			default:
				return;
		}
		entry.flow = { ...entry.flow, events: [...entry.flow.events, next].slice(-MAX_EVENTS) };
		this.publish(entry);
	}

	private publish(entry: FlowEntry): void {
		this.onFlow(entry.flow);
	}

	private prune(): void {
		const cutoff = Date.now() - FINISHED_FLOW_TTL_MS;
		for (const [id, entry] of this.flows) {
			if (entry.flow.status !== "running" && entry.flow.startedAt < cutoff) this.flows.delete(id);
		}
	}
}
