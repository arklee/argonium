import type { Dispose, GuiErrorCode } from "@argonium/gui-sdk";

export class GuiError extends Error {
	constructor(
		readonly code: GuiErrorCode,
		message: string = code,
	) {
		super(message);
		this.name = "GuiError";
	}
}

export interface Definition {
	id: string;
	revision: string;
	activate(instance: Activation): Promise<undefined | Dispose>;
}

/** One lifetime per activation, never shared even when the same revision is loaded again. */
export class Activation {
	private readonly controller = new AbortController();
	readonly signal = this.controller.signal;
	private readonly cleanups = new Set<Dispose>();
	private readonly pending: Dispose[] = [];
	private committed = false;
	get ready() {
		return this.committed && !this.signal.aborted;
	}
	constructor(
		readonly id: string,
		readonly revision: string,
		readonly order: number,
	) {}

	readonly onDispose = (cleanup: Dispose): Dispose => {
		if (typeof cleanup !== "function") throw new GuiError("invalid");
		const once = () => {
			if (!this.cleanups.delete(once)) return;
			try {
				cleanup();
			} catch {
				console.warn("[GUI] cleanup failed", this.id);
			}
		};
		this.cleanups.add(once);
		if (this.signal.aborted) once();
		return once;
	};

	beforeCommit(fn: Dispose) {
		if (this.signal.aborted || this.committed) throw new GuiError("stale");
		this.pending.push(fn);
	}
	commit() {
		if (this.signal.aborted) return;
		this.committed = true;
		for (const publish of this.pending.splice(0)) publish();
	}
	dispose() {
		this.controller.abort();
		this.pending.length = 0;
		for (const fn of [...this.cleanups].reverse()) fn();
	}
}

/** Owned by one window + backend epoch. An unrelated registry change must not restart a module. */
export class GuiRuntime {
	private readonly active = new Map<string, Activation>();
	private nextOrder = 0;
	constructor(private readonly report: (id: string, error: unknown) => void) {}
	sync(definitions: readonly Definition[], awaitingGlobalSnapshot = false) {
		const wanted = new Map(definitions.map((d) => [d.id, d]));
		for (const [id, instance] of this.active) {
			// Revalidate the selected external revision once global declarations arrive. Never stall bundled UI.
			if (awaitingGlobalSnapshot && instance.ready && id.startsWith("ext:")) continue;
			if (wanted.get(id)?.revision === instance.revision) continue;
			this.active.delete(id);
			instance.dispose();
		}
		for (const definition of wanted.values()) {
			if (this.active.has(definition.id)) continue;
			const instance = new Activation(definition.id, definition.revision, this.nextOrder++);
			this.active.set(instance.id, instance);
			void this.start(definition, instance);
		}
	}
	private async start(definition: Definition, instance: Activation) {
		try {
			const cleanup = await definition.activate(instance);
			if (typeof cleanup === "function") instance.onDispose(cleanup);
			if (instance.signal.aborted && this.active.get(instance.id) === instance) this.active.delete(instance.id);
			instance.commit();
		} catch (error) {
			if (instance.signal.aborted) return;
			instance.dispose();
			// Keep the failed revision in active across streamed updates until withdrawal, replacement or suspend().
			// Built-ins have a fixed bundled revision, so normally only a sync after reconnect retries them.
			this.report(instance.id, error);
		}
	}
	suspend(trusted: boolean) {
		for (const [id, instance] of this.active) {
			if (instance.ready && (trusted || id.startsWith("builtin:"))) continue;
			this.active.delete(id);
			instance.dispose();
		}
	}
	dispose() {
		this.sync([]);
	}
}
