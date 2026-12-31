import {
	type AgentClient,
	type Interaction,
	type ModelInfo,
	type ModelRef,
	type ProjectPrefs,
	SessionMirror,
	WebSocketAgentClient,
} from "@argonium/shared";
import { basename, commandFor, type Thread } from "./thread";

export function address(raw: string) {
	const url = new URL(raw.trim().replace(/^ws(s?):/, "http$1:"));
	const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (
		(!local && url.protocol !== "https:") ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== "/"
	) {
		throw new Error("请输入 HTTPS 网关地址，本机调试也可使用 http://127.0.0.1:端口");
	}
	return url.origin;
}

export interface Pairing {
	origin: string;
	token: string;
}

// Validate both fresh and restored credentials before opening a socket. Never accept an owner token.
export function pairing(origin: string, token: unknown): Pairing {
	if (typeof token !== "string" || !/^dev_[a-z0-9]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("设备凭据无效");
	return { origin: address(origin), token };
}

export async function pair(raw: string, code: string, signal: AbortSignal): Promise<Pairing> {
	const origin = address(raw);
	const normalized = code.replace(/[\s-]/g, "").toUpperCase();
	if (!/^[A-Z0-9]{8}$/.test(normalized)) throw new Error("请输入 8 位直连配对码");
	const response = await fetch(`${origin}/pair`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: normalized, name: "Argonium Mobile" }),
		signal,
		redirect: "error",
	});
	if (!response.ok) throw new Error("配对失败，请检查地址和配对码");
	const { token } = (await response.json()) as { token?: string };
	if (signal.aborted) throw new Error("连接超时");
	return pairing(origin, token);
}

export function connect(saved: Pairing) {
	const { origin, token } = pairing(saved.origin, saved.token);
	return new Remote(
		new WebSocketAgentClient({ url: origin.replace(/^http/, "ws"), token, clientName: "argonium-mobile" }),
	);
}

export type Target = { cwd: string } | { folderless: true };

export function findModel(models: ModelInfo[] | undefined, ref?: ModelRef) {
	return models?.find((m) => m.provider === ref?.provider && m.id === ref.id);
}

export function visibleProjects(projects: ProjectPrefs[]) {
	return projects
		.filter((p) => p.cwd && !p.hidden)
		.sort(
			(a, b) =>
				Number(!!b.pinned) - Number(!!a.pinned) || (b.addedAt ?? 0) - (a.addedAt ?? 0) || a.cwd.localeCompare(b.cwd),
		);
}

// Keep one open transcript. SessionMirror owns sequence gaps, reconnects and replays.
export class Remote {
	private mirror: SessionMirror;
	private active?: string;
	private off: (() => void)[];
	private revision = 0;
	private modelRevision = 0;
	private opening = false;
	private threads: (Thread & { sessionPath: string; empty: boolean })[] = [];
	readonly drafts = new Map<string, string>();
	projects?: ProjectPrefs[];
	projectError = "";
	models?: ModelInfo[];
	modelError = "";
	error = "";
	onChange = () => {};
	constructor(private client: AgentClient) {
		this.mirror = new SessionMirror(client);
		this.off = [
			this.mirror.subscribe(() => this.onChange()),
			client.onConnectionChange((connection) => {
				if (connection.status === "connected") {
					if (this.member) this.clear();
					else this.reload();
				} else {
					this.revision++;
					this.modelRevision++;
					this.models = undefined;
					this.projects = undefined;
					if (connection.status === "failed") this.clear();
				}
				this.onChange();
			}),
			client.onGlobalEvent((event) => {
				if (event.type === "worker_changed" && event.worker.ready) {
					this.projects = undefined;
					if (event.worker.slot === 0) void this.refreshModels();
				}
				if (event.type === "providers_changed") void this.refreshModels();
				if (event.type === "projects_changed") this.projects = undefined;
				if (event.type === "sessions_changed" || event.type === "projects_changed") void this.refresh();
			}),
		];
		if (client.connection.status === "connected") this.reload();
	}
	get status() {
		return this.client.connection.status;
	}
	get member() {
		return this.client.hasCapability("collaboration.member");
	}
	get canCreate() {
		return this.status === "connected" && !this.member;
	}
	get folderless() {
		return this.canCreate && this.client.hasCapability("sessions.folderless");
	}
	get revoked() {
		const c = this.client.connection;
		return c.status === "failed" && c.error.code === "unauthorized";
	}
	get connectionHint() {
		const c = this.client.connection;
		if (this.revoked) return "配对已失效，请重新配对。";
		if (c.status === "failed") return "无法连接，请检查网关与应用版本是否兼容。";
		if (c.status === "disconnected" || (c.status === "connecting" && c.attempt > 0))
			return "连接已断开，正在自动重试。请检查网络或端口转发。";
		if (c.status === "connecting") return "正在连接电脑…";
		if (this.member) return "当前账号只能查看共享内容，请使用网页版。";
		const id = this.active;
		if (id && !this.mirror.isSyncing(id) && (this.mirror.isUnloaded(id) || !this.get(id)))
			return "会话未恢复，请返回列表重试。";
		return "";
	}
	private clear() {
		this.modelRevision++;
		this.models = undefined;
		this.modelError = "";
		this.active = undefined;
		this.threads = [];
		this.drafts.clear();
		this.projects = undefined;
		this.error = this.projectError = "";
	}
	get name() {
		const c = this.client.connection;
		return c.status === "connected" ? c.environment.name : "电脑";
	}
	resume() {
		this.client.reconnectNow?.();
		this.projects = undefined;
		this.reload();
	}
	private reload() {
		void this.refreshModels();
		void this.refresh();
		const id = this.active;
		if (id && this.canCreate && this.mirror.isUnloaded(id)) {
			void this.mirror.reopen(id).catch(() => {
				if (this.active === id) this.onChange();
			});
		}
	}
	async refreshModels() {
		if (!this.canCreate) return;
		const revision = ++this.modelRevision;
		this.modelError = "";
		this.models = undefined;
		this.onChange();
		try {
			const { models } = await this.client.request("models.list", {}, { timeoutMs: 8000 });
			if (revision !== this.modelRevision) return;
			this.models = models.filter((model) => model.provider !== "faux");
		} catch {
			if (revision !== this.modelRevision) return;
			this.modelError = "无法读取模型，请刷新重试。";
		}
		this.onChange();
	}
	async setModel(sessionId: string, model: ModelRef) {
		if (!this.ready(sessionId) || this.get(sessionId)?.status !== "idle" || !findModel(this.models, model))
			throw new Error("当前无法切换模型");
		await this.client.request("sessions.setModel", {
			sessionId,
			model: { provider: model.provider, id: model.id },
			sessionOnly: true,
		});
	}
	async refresh() {
		if (!this.canCreate) return;
		const revision = ++this.revision;
		try {
			const [{ sessions }, projects] = await Promise.all([
				this.client.request("sessions.list", { includeEmptyId: this.active }),
				this.projects ??
					this.client
						.request("projects.list", {}, { timeoutMs: 8000 })
						.then((result) => visibleProjects(result.projects))
						.catch(() => undefined),
			]);
			if (revision !== this.revision) return;
			this.projects = projects;
			this.projectError = projects ? "" : "无法读取项目，请刷新重试。";
			const names = new Map(projects?.map((p) => [p.cwd, p.name]));
			// The Gateway omits empty sessions other than the active one. Keep local drafts reachable.
			const known = new Set(sessions.map((s) => s.sessionId));
			const drafts = this.threads.filter((s) => s.empty && !known.has(s.id) && this.drafts.get(s.id)?.trim());
			this.threads = sessions
				.filter((s) => !s.archived)
				.sort((a, b) => (b.lastPromptAt ?? b.modifiedAt) - (a.lastPromptAt ?? a.modifiedAt))
				.map((s) => ({
					id: s.sessionId,
					sessionPath: s.sessionPath,
					empty: s.messageCount === 0,
					title: s.name || s.firstMessage || "新对话",
					project: s.folderless ? "无文件夹" : names.get(s.cwd) || basename(s.cwd),
					waiting: s.awaitingInput,
					running: s.running,
				}));
			this.threads.unshift(...drafts);
			this.error = "";
		} catch {
			if (revision !== this.revision) return;
			this.error = "暂时无法读取会话，请检查连接和账号权限。";
		}
		this.onChange();
	}
	list() {
		return this.threads;
	}
	get(id: string) {
		return this.active === id ? this.mirror.get(id) : undefined;
	}
	async open(id: string) {
		const summary = this.threads.find((s) => s.id === id);
		if (!summary) throw new Error("该会话已不可用");
		return this.activate(() => this.mirror.attach(id, summary.sessionPath), id);
	}
	async create(target: Target) {
		if ("folderless" in target) {
			if (!this.folderless) throw new Error("当前网关不支持无文件夹会话");
		} else if (!this.projects?.some((p) => p.cwd === target.cwd)) {
			throw new Error("项目已变更，请刷新后重试");
		}
		const id = await this.activate(() => this.mirror.create(target));
		void this.refresh();
		return id;
	}
	private async activate(load: () => Promise<{ sessionId: string }>, expected?: string) {
		if (this.opening || !this.canCreate) throw new Error("请等待连接恢复");
		const revision = this.revision;
		this.opening = true;
		try {
			const { sessionId } = await load();
			if (revision !== this.revision || !this.canCreate) {
				void this.mirror.detach(sessionId);
				throw new Error("请等待连接恢复");
			}
			if (expected && sessionId !== expected) {
				void this.mirror.detach(sessionId);
				throw new Error("会话已变更，请刷新列表");
			}
			if (this.active && this.active !== sessionId) void this.mirror.detach(this.active);
			this.active = sessionId;
			return sessionId;
		} finally {
			this.opening = false;
		}
	}
	ready(id: string) {
		const s = this.get(id);
		return (
			this.active === id &&
			!!s &&
			!s.readOnly &&
			this.canCreate &&
			!this.mirror.isSyncing(id) &&
			!this.mirror.isUnloaded(id)
		);
	}
	async send(sessionId: string, text: string, clientMessageId: string) {
		if (!this.ready(sessionId) || this.get(sessionId)?.status !== "idle") throw new Error("会话当前不可发送");
		return this.client.request("sessions.prompt", { sessionId, text, clientMessageId });
	}
	async stop(sessionId: string) {
		if (!this.ready(sessionId)) throw new Error("会话正在同步");
		return this.client.request("sessions.abort", { sessionId });
	}
	async respond(sessionId: string, pending: Interaction, allow: boolean) {
		if (
			!this.ready(sessionId) ||
			this.get(sessionId)?.pendingInteractions[0] !== pending ||
			!commandFor(pending) ||
			(pending.expiresAt !== undefined && pending.expiresAt <= Date.now())
		)
			throw new Error("请求已变更，请重新确认");
		const { accepted } = await this.client.request("interactions.respond", {
			sessionId,
			interactionId: pending.id,
			response: { decision: allow ? "allow" : "deny" },
		});
		if (!accepted) throw new Error("请求已失效");
	}
	dispose() {
		this.revision++;
		this.clear();
		for (const unsubscribe of this.off) unsubscribe();
		this.mirror.dispose();
		this.client.close();
	}
}
