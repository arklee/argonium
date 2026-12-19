import { type AgentClient, type Interaction, SessionMirror, WebSocketAgentClient } from "@argonium/shared";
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

export async function pair(raw: string, code: string, signal: AbortSignal) {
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
	if (!token?.startsWith("dev_") || signal.aborted) throw new Error("未取得设备凭据");
	return new Remote(
		new WebSocketAgentClient({ url: origin.replace(/^http/, "ws"), token, clientName: "argonium-mobile" }),
	);
}

// Keep one open transcript. SessionMirror owns sequence gaps, reconnects and replays.
export class Remote {
	private mirror: SessionMirror;
	private active?: string;
	private off: (() => void)[];
	private revision = 0;
	private threads: (Thread & { sessionPath?: string })[] = [];
	error = "";
	onChange = () => {};
	constructor(private client: AgentClient) {
		this.mirror = new SessionMirror(client);
		this.off = [
			this.mirror.subscribe(() => this.onChange()),
			client.onConnectionChange((connection) => {
				if (connection.status === "connected") void this.refresh();
				else this.revision++;
				this.onChange();
			}),
			client.onGlobalEvent((event) => {
				if (event.type === "sessions_changed") void this.refresh();
			}),
		];
		if (client.connection.status === "connected") void this.refresh();
	}
	get status() {
		return this.client.connection.status;
	}
	get name() {
		const c = this.client.connection;
		return c.status === "connected" ? c.environment.name : "电脑";
	}
	resume() {
		this.client.reconnectNow?.();
		void this.refresh();
	}
	async refresh() {
		if (this.status !== "connected") return;
		const revision = ++this.revision;
		try {
			const { sessions } = await this.client.request("sessions.list", {});
			if (revision !== this.revision) return;
			this.threads = sessions
				.filter((s) => !s.archived)
				.sort((a, b) => b.modifiedAt - a.modifiedAt)
				.map((s) => ({
					id: s.sessionId,
					sessionPath: s.sessionPath,
					title: s.name || s.firstMessage || "未命名会话",
					project: basename(s.cwd),
					waiting: s.awaitingInput,
					running: s.running,
				}));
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
		return this.mirror.get(id);
	}
	async open(id: string) {
		if (this.status !== "connected") throw new Error("请等待连接恢复");
		const summary = this.threads.find((s) => s.id === id);
		if (!summary) throw new Error("该会话已不可用");
		const session = await this.mirror.attach(id, summary.sessionPath);
		if (session.sessionId !== id) {
			void this.mirror.detach(session.sessionId);
			throw new Error("会话已变更，请刷新列表");
		}
		if (this.active && this.active !== id) void this.mirror.detach(this.active);
		this.active = id;
	}
	ready(id: string) {
		const s = this.get(id);
		return (
			this.active === id &&
			!!s &&
			!s.readOnly &&
			this.status === "connected" &&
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
		for (const unsubscribe of this.off) unsubscribe();
		this.mirror.dispose();
		this.client.close();
	}
}
